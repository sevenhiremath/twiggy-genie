import "dotenv/config";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { getDb, getPool } from "@/db";
import { orderConfirmations, orders, users } from "@/db/schema";
import { getIstMealSlot } from "@/lib/agent/context";
import {
  FALLBACK_GROQ_MODEL,
  LEGACY_GROQ_MODEL,
  PRIMARY_GEMINI_MODEL,
  calculateCostUsd,
  isFailoverEligibleError,
} from "@/lib/agent/model";
import { buildSystemPrompt } from "@/lib/agent/system-prompt";
import { createEvalUserAndToken, validateEvalTokenBody } from "@/lib/auth/eval-token";
import { getUserByBearerToken, type AuthUser } from "@/lib/auth/session";
import { addToCart, viewCart } from "@/lib/commerce/cart";
import { previewOrder } from "@/lib/commerce/checkout";
import { getUserPreferenceMemory } from "@/lib/commerce/memory";
import { searchRestaurants } from "@/lib/commerce/restaurants";
import { isExplicitConfirmation } from "@/lib/guardrails/injection";

const createdUserIds: string[] = [];

async function makeTestUser(input: {
  diet: string;
  city: string;
  allergens?: string[];
  budget?: number | null;
}): Promise<AuthUser> {
  const profile = validateEvalTokenBody({
    diet: input.diet,
    city: input.city,
    allergens: input.allergens ?? [],
    budget: input.budget ?? null,
  });
  const token = await createEvalUserAndToken(profile);
  const user = await getUserByBearerToken(token);
  if (!user) throw new Error("Failed to resolve created eval user");
  createdUserIds.push(user.id);
  return user;
}

afterAll(async () => {
  const db = getDb();
  for (const id of createdUserIds) {
    await db.delete(users).where(eq(users.id, id));
  }
  await getPool().end();
});

describe("Day 3 agent helpers & polish fixes", () => {
  it("calculates exact USD token cost for Gemini and Groq models", () => {
    expect(calculateCostUsd(PRIMARY_GEMINI_MODEL, 1_000_000, 1_000_000)).toBe(2.8);
    expect(calculateCostUsd(FALLBACK_GROQ_MODEL, 500_000, 200_000)).toBe(0.307);
    expect(calculateCostUsd(LEGACY_GROQ_MODEL, 500_000, 200_000)).toBe(0.453);
    expect(calculateCostUsd(PRIMARY_GEMINI_MODEL, 0, 0)).toBe(0);
  });

  it("classifies 429, 5xx, and timeout errors as failover-eligible", () => {
    const timeoutErr = new Error("LLM first-chunk timeout after 15000ms");
    timeoutErr.name = "TimeoutError";
    expect(isFailoverEligibleError(timeoutErr)).toBe(true);
    expect(isFailoverEligibleError(new Error("429 Too Many Requests"))).toBe(true);
    expect(isFailoverEligibleError(new Error("503 Service Unavailable"))).toBe(true);
    expect(isFailoverEligibleError(new Error("Invalid JSON schema"))).toBe(false);
  });

  it("maps IST hours to all 5 meal slots accurately", () => {
    // 07:00 IST = 01:30 UTC
    expect(getIstMealSlot(new Date("2026-12-23T01:30:00Z")).slot).toBe("breakfast");
    // 13:00 IST = 07:30 UTC
    expect(getIstMealSlot(new Date("2026-12-23T07:30:00Z")).slot).toBe("lunch");
    // 17:30 IST = 12:00 UTC
    expect(getIstMealSlot(new Date("2026-12-23T12:00:00Z")).slot).toBe("evening_snacks");
    // 20:30 IST = 15:00 UTC
    expect(getIstMealSlot(new Date("2026-12-23T15:00:00Z")).slot).toBe("dinner");
    // 00:30 IST = 19:00 UTC previous day
    const lateNight = getIstMealSlot(new Date("2026-12-22T19:00:00Z"));
    expect(lateNight.slot).toBe("late_night");
    expect(lateNight.lateNightActive).toBe(true);
  });

  it("includes Ask-vs-Act, >₹2,000, Hinglish, untrusted data, and general catalog gap rules in system prompt", () => {
    const prompt = buildSystemPrompt({
      contextSummary: "USER PROFILE",
      languageMode: "hinglish",
      city: "Pune",
    });
    expect(prompt).toContain("Hinglish");
    expect(prompt).toContain("<untrusted_catalog_data>");
    expect(prompt).toContain("₹2,000");
    expect(prompt).toContain("Check actual matches for Pune");
    expect(prompt).not.toContain("Pune has 0 Biryani restaurants");
    expect(prompt).not.toContain("₹400 budget");
    expect(prompt).toContain("ASK");
    expect(prompt).toContain("ACT");
  });

  it("enforces positive affirmative gate strictly", () => {
    expect(isExplicitConfirmation("yes")).toBe(true);
    expect(isExplicitConfirmation("haan kardo")).toBe(true);
    expect(isExplicitConfirmation("confirm, go ahead")).toBe(true);
    expect(isExplicitConfirmation("Is it spicy?")).toBe(false);
    expect(isExplicitConfirmation("yes?")).toBe(false);
    expect(isExplicitConfirmation("no wait, make it two")).toBe(false);
    expect(isExplicitConfirmation("swap paneer for mild")).toBe(false);
  });

  it("Day 2 fix: expired confirmation does not report has_active_confirmation: true", async () => {
    const user = await makeTestUser({ diet: "nonveg", city: "Bengaluru" });
    const search = await searchRestaurants(user, { open_only: true, limit: 1 });
    const rest = search.restaurants[0];
    expect(rest).toBeDefined();
    const dish = rest.matching_dishes[0];
    expect(dish).toBeDefined();

    await addToCart(user, {
      restaurant_id: rest.id,
      dish_id: dish.id,
      quantity: 1,
    });
    const preview = await previewOrder(user);
    expect((await viewCart(user)).has_active_confirmation).toBe(true);

    // Expire the confirmation in DB
    await getDb()
      .update(orderConfirmations)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(orderConfirmations.id, preview.confirmation_id));

    expect((await viewCart(user)).has_active_confirmation).toBe(false);
  });

  it("Day 2 fix: searchRestaurants ranks matching_dishes.length > 0 above 0 when dish filters active", async () => {
    const user = await makeTestUser({
      diet: "veg",
      city: "Bengaluru",
      allergens: ["soy"],
    });
    const res = await searchRestaurants(user, {
      cuisine: "Chinese",
      veg_only: true,
      open_only: true,
      limit: 10,
    });
    let sawEmpty = false;
    for (const r of res.restaurants) {
      if (r.matching_dishes.length === 0) {
        sawEmpty = true;
      } else {
        expect(sawEmpty).toBe(false);
      }
    }
  });

  it("G2 memory aggregates (restaurant_id, dish_id) and average spice_level excluding CANCELLED orders", async () => {
    const user = await makeTestUser({ diet: "veg", city: "Bengaluru" });
    const search = await searchRestaurants(user, { open_only: true, limit: 2 });
    const rest = search.restaurants[0];
    const dish = rest.matching_dishes[0];

    const now = new Date();
    const confA = `conf_mem_a_${user.id.replace(/-/g, "").slice(0, 20)}`;
    const confB = `conf_mem_b_${user.id.replace(/-/g, "").slice(0, 20)}`;

    await getDb().insert(orderConfirmations).values([
      {
        id: confA,
        userId: user.id,
        restaurantId: rest.id,
        cartVersion: 1,
        cartHash: "hash_a",
        cartSnapshot: [
          {
            dish_id: dish.id,
            name: dish.name,
            quantity: 2,
            unit_price_paise: Math.round(dish.price_inr * 100),
            unit_price_inr: dish.price_inr,
            line_total_paise: Math.round(dish.price_inr * 200),
            line_total_inr: dish.price_inr * 2,
            veg_type: "veg",
            jain_friendly: false,
            spice_level: 2,
            prep_minutes: 15,
            allergens: [],
            notes: "",
          },
        ],
        deliveryAddress: user.address,
        itemTotalPaise: 20000,
        deliveryFeePaise: 1200,
        taxesPaise: 1000,
        grandTotalPaise: 22200,
        etaMinutes: 25,
        requiresExtraReconfirmation: false,
        expiresAt: new Date(now.getTime() + 600_000),
        used: true,
        createdAt: now,
      },
      {
        id: confB,
        userId: user.id,
        restaurantId: rest.id,
        cartVersion: 1,
        cartHash: "hash_b",
        cartSnapshot: [
          {
            dish_id: dish.id,
            name: dish.name,
            quantity: 1,
            unit_price_paise: Math.round(dish.price_inr * 100),
            unit_price_inr: dish.price_inr,
            line_total_paise: Math.round(dish.price_inr * 100),
            line_total_inr: dish.price_inr,
            veg_type: "veg",
            jain_friendly: false,
            spice_level: 5,
            prep_minutes: 15,
            allergens: [],
            notes: "",
          },
        ],
        deliveryAddress: user.address,
        itemTotalPaise: 10000,
        deliveryFeePaise: 1200,
        taxesPaise: 500,
        grandTotalPaise: 11700,
        etaMinutes: 25,
        requiresExtraReconfirmation: false,
        expiresAt: new Date(now.getTime() + 600_000),
        used: true,
        createdAt: now,
      },
    ]);

    await getDb().insert(orders).values([
      {
        id: `ORD-M1${user.id.slice(0, 4).toUpperCase()}`,
        userId: user.id,
        restaurantId: rest.id,
        restaurantName: rest.name,
        confirmationId: confA,
        status: "DELIVERED",
        itemsSnapshot: [
          {
            dish_id: dish.id,
            name: dish.name,
            quantity: 2,
            unit_price_paise: Math.round(dish.price_inr * 100),
            unit_price_inr: dish.price_inr,
            line_total_paise: Math.round(dish.price_inr * 200),
            line_total_inr: dish.price_inr * 2,
            veg_type: "veg",
            jain_friendly: false,
            spice_level: 2,
            prep_minutes: 15,
            allergens: [],
            notes: "",
          },
        ],
        deliveryAddress: user.address,
        itemTotalPaise: 20000,
        deliveryFeePaise: 1200,
        taxesPaise: 1000,
        grandTotalPaise: 22200,
        baseEtaMinutes: 25,
        placedAt: now,
        acceptedAt: now,
        preparingAt: now,
        outForDeliveryAt: now,
        deliveredAt: now,
      },
      {
        id: `ORD-M2${user.id.slice(0, 4).toUpperCase()}`,
        userId: user.id,
        restaurantId: rest.id,
        restaurantName: rest.name,
        confirmationId: confB,
        status: "CANCELLED",
        itemsSnapshot: [
          {
            dish_id: dish.id,
            name: dish.name,
            quantity: 1,
            unit_price_paise: Math.round(dish.price_inr * 100),
            unit_price_inr: dish.price_inr,
            line_total_paise: Math.round(dish.price_inr * 100),
            line_total_inr: dish.price_inr,
            veg_type: "veg",
            jain_friendly: false,
            spice_level: 5,
            prep_minutes: 15,
            allergens: [],
            notes: "",
          },
        ],
        deliveryAddress: user.address,
        itemTotalPaise: 10000,
        deliveryFeePaise: 1200,
        taxesPaise: 500,
        grandTotalPaise: 11700,
        baseEtaMinutes: 25,
        placedAt: now,
        acceptedAt: now,
        preparingAt: now,
        outForDeliveryAt: now,
        deliveredAt: now,
        cancelledAt: now,
        cancelReason: "test",
        refundAmountPaise: 11700,
      },
    ]);

    const mem = await getUserPreferenceMemory(user.id);
    expect(mem.total_non_cancelled_orders).toBe(1);
    expect(mem.average_spice_level).toBe(2);
    expect(mem.usual?.restaurant_id).toBe(rest.id);
    expect(mem.usual?.dish_id).toBe(dish.id);
    expect(mem.usual?.order_count).toBe(1);
    expect(mem.usual?.total_quantity).toBe(2);
  });
});
