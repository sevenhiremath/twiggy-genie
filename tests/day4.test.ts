import "dotenv/config";
import { APICallError, RetryError } from "ai";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it, vi } from "vitest";
import { POST as chatPost, PATCH as chatPatch } from "@/app/api/chat/route";
import { GET as suggestionsGet } from "@/app/api/suggestions/route";
import { getDb, getPool } from "@/db";
import { chatSessions, users } from "@/db/schema";
import {
  buildSuggestionChips,
  clearWeatherCacheForTests,
  describeWeatherCode,
  getCityWeather,
  getIstMealSlot,
} from "@/lib/agent/context";
import { isFailoverEligibleError } from "@/lib/agent/model";
import { buildSystemPrompt } from "@/lib/agent/system-prompt";
import { createEvalUserAndToken, validateEvalTokenBody } from "@/lib/auth/eval-token";
import { getUserByBearerToken, type AuthUser } from "@/lib/auth/session";
import { getUserPreferenceMemory } from "@/lib/commerce/memory";
import { searchRestaurants } from "@/lib/commerce/restaurants";
import { getAllergenConflicts } from "@/lib/guardrails/allergens";

const createdUserIds: string[] = [];

async function makeUserWithToken(input: {
  diet: string;
  city: string;
  allergens?: string[];
  budget?: number | null;
}): Promise<{ user: AuthUser; token: string }> {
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
  return { user, token };
}

afterAll(async () => {
  const db = getDb();
  for (const id of createdUserIds) {
    await db.delete(users).where(eq(users.id, id));
  }
  await getPool().end();
});

describe("Day 3 polish fix: isFailoverEligibleError", () => {
  it("only fails over on APICallError 429, 404, 5xx, or isRetryable=true", () => {
    const mkApiErr = (statusCode: number, isRetryable: boolean) =>
      new APICallError({
        message: `HTTP ${statusCode}`,
        url: "https://example.com",
        requestBodyValues: {},
        statusCode,
        isRetryable,
      });

    expect(isFailoverEligibleError(mkApiErr(400, false))).toBe(false);
    expect(isFailoverEligibleError(mkApiErr(401, false))).toBe(false);
    expect(isFailoverEligibleError(mkApiErr(403, false))).toBe(false);
    expect(isFailoverEligibleError(mkApiErr(422, false))).toBe(false);
    expect(isFailoverEligibleError(mkApiErr(404, false))).toBe(true);
    expect(isFailoverEligibleError(mkApiErr(429, false))).toBe(true);
    expect(isFailoverEligibleError(mkApiErr(500, false))).toBe(true);
    expect(isFailoverEligibleError(mkApiErr(503, false))).toBe(true);
    expect(isFailoverEligibleError(mkApiErr(400, true))).toBe(true);

    // Day 4 eval fix (I02): unwrap Vercel AI SDK RetryError wrapping 503/high-demand errors.
    const retry503 = new RetryError({
      message: "Failed after 3 attempts. Last error: This model is currently experiencing high demand.",
      reason: "maxRetriesExceeded",
      errors: [mkApiErr(503, true)],
    });
    expect(isFailoverEligibleError(retry503)).toBe(true);

    const retry401 = new RetryError({
      message: "Failed after 1 attempt.",
      reason: "errorNotRetryable",
      errors: [mkApiErr(401, false)],
    });
    expect(isFailoverEligibleError(retry401)).toBe(false);

    expect(
      isFailoverEligibleError(
        new Error("This model is currently experiencing high demand. Please try again later.")
      )
    ).toBe(true);

    expect(
      isFailoverEligibleError(
        new APICallError({
          message: "The model `llama-3.3-70b-versatile` does not exist or you do not have access to it.",
          url: "https://api.groq.com/openai/v1/chat/completions",
          requestBodyValues: {},
          statusCode: 400,
          isRetryable: false,
        })
      )
    ).toBe(true);

    expect(
      isFailoverEligibleError(
        new APICallError({
          message: "Request too large for model `openai/gpt-oss-20b` on tokens per minute (TPM): Limit 8000, Requested 8018",
          url: "https://api.groq.com/openai/v1/chat/completions",
          requestBodyValues: {},
          statusCode: 413,
          isRetryable: false,
        })
      )
    ).toBe(true);
  });

  it("Day 4 eval fix: system prompt enforces English default in auto mode, allergen disclosure, and user-typed custom address", () => {
    const autoPrompt = buildSystemPrompt({
      contextSummary: "USER PROFILE",
      languageMode: "auto",
      city: "Bengaluru",
    });
    expect(autoPrompt).toContain("Default strictly to English");
    expect(autoPrompt).toContain("explicitly refuse it citing the allergen conflict");
    expect(autoPrompt).toContain("pass that exact address as delivery_address to preview_order");
  });
});

describe("Bonus #1: Hinglish query modifiers, allergen synonyms & session persistence", () => {
  it("handles Hinglish query modifiers end-to-end in searchRestaurants", async () => {
    const blrVeg = await makeUserWithToken({
      diet: "veg",
      city: "Bengaluru",
      allergens: ["moongfali"],
    });
    const spicy = await searchRestaurants(blrVeg.user, {
      query: "teekha shakahari 300 ke andar",
      open_only: true,
    });
    expect(spicy.open_count_in_results).toBeGreaterThan(0);
    for (const r of spicy.restaurants) {
      for (const d of r.matching_dishes) {
        expect(d.veg_type).toBe("veg");
        expect(d.spice_level).toBeGreaterThanOrEqual(3);
        expect(d.estimated_total_inr).toBeLessThanOrEqual(300);
        expect(getAllergenConflicts(["peanut"], d)).toEqual([]);
      }
    }

    const mild = await searchRestaurants(blrVeg.user, {
      query: "kam teekha",
      open_only: true,
    });
    expect(mild.open_count_in_results).toBeGreaterThan(0);
    for (const r of mild.restaurants) {
      for (const d of r.matching_dishes) {
        expect(d.spice_level).toBeLessThanOrEqual(2);
      }
    }

    const jainUser = await makeUserWithToken({ diet: "jain", city: "Mumbai" });
    const jainRes = await searchRestaurants(jainUser.user, {
      query: "bina pyaz lahsun",
      open_only: true,
    });
    expect(jainRes.open_count_in_results).toBeGreaterThan(0);
    for (const r of jainRes.restaurants) {
      for (const d of r.matching_dishes) {
        expect(d.veg_type).toBe("veg");
        expect(d.jain_friendly).toBe(true);
      }
    }

    const dessertRes = await searchRestaurants(blrVeg.user, {
      query: "meetha mithai",
      open_only: true,
    });
    expect(dessertRes.open_count_in_results).toBeGreaterThan(0);
    for (const r of dessertRes.restaurants) {
      expect(r.cuisine).toBe("Desserts");
    }
  });

  it("canonicalizes Hinglish allergen synonyms in profile and Layer 2 scan", () => {
    expect(getAllergenConflicts(["moongfali"], { name: "Singdana Chaat", allergens: [] })).toEqual([
      "peanut",
    ]);
    expect(getAllergenConflicts(["dahi"], { name: "Doodh Malai Rabri", allergens: [] })).toEqual([
      "dairy",
    ]);
    expect(getAllergenConflicts(["kaju"], { name: "Badam Pista Roll", allergens: [] })).toEqual([
      "tree_nut",
    ]);
    expect(getAllergenConflicts(["jhinga"], { name: "Jhinga Masala", allergens: [] })).toEqual([
      "shellfish",
    ]);
    expect(getAllergenConflicts(["anda"], { name: "Anda Bhurji", allergens: [] })).toEqual(["egg"]);
  });

  it("persists chat_sessions.language_mode via PATCH /api/chat and enforces ownership", async () => {
    const owner = await makeUserWithToken({ diet: "veg", city: "Bengaluru" });
    const other = await makeUserWithToken({ diet: "veg", city: "Bengaluru" });

    const [created] = await getDb()
      .insert(chatSessions)
      .values({ userId: owner.user.id, title: "Hinglish test", languageMode: "auto" })
      .returning({ id: chatSessions.id });

    const patchRes = await chatPatch(
      new Request("http://127.0.0.1:3000/api/chat", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${owner.token}`,
        },
        body: JSON.stringify({ session_id: created.id, language_mode: "hinglish" }),
      })
    );
    expect(patchRes.status).toBe(200);
    const patchJson = (await patchRes.json()) as {
      ok: boolean;
      data: { session_id: string; language_mode: string };
    };
    expect(patchJson.ok).toBe(true);
    expect(patchJson.data.language_mode).toBe("hinglish");

    const [reloaded] = await getDb()
      .select({ languageMode: chatSessions.languageMode })
      .from(chatSessions)
      .where(eq(chatSessions.id, created.id))
      .limit(1);
    expect(reloaded.languageMode).toBe("hinglish");

    const crossUserRes = await chatPatch(
      new Request("http://127.0.0.1:3000/api/chat", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${other.token}`,
        },
        body: JSON.stringify({ session_id: created.id, language_mode: "en" }),
      })
    );
    expect(crossUserRes.status).toBe(404);

    // Sanity check POST /api/chat still rejects unauthenticated requests
    const unauthPost = await chatPost(
      new Request("http://127.0.0.1:3000/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "hi" }),
      })
    );
    expect(unauthPost.status).toBe(401);
  });
});

describe("Bonus #2: Open-Meteo 30m cache, timeout fallback & GET /api/suggestions", () => {
  it("maps WMO codes and caches Open-Meteo weather for 30 minutes per city", async () => {
    clearWeatherCacheForTests();
    expect(describeWeatherCode(61).condition).toBe("rainy");
    expect(describeWeatherCode(0).condition).toBe("clear");
    expect(describeWeatherCode(95).condition).toBe("stormy");
    expect(describeWeatherCode(null).condition).toBe("unavailable");

    const mockFetch = vi.fn<typeof fetch>(async () =>
      new Response(
        JSON.stringify({ current: { temperature_2m: 24.4, weather_code: 61 } }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    const t0 = 1_700_000_000_000;
    const first = await getCityWeather("Bengaluru", { fetchImpl: mockFetch, nowMs: t0 });
    expect(first.source).toBe("open-meteo");
    expect(first.cached).toBe(false);
    expect(first.condition).toBe("rainy");
    expect(first.temperature_c).toBe(24.4);
    expect(mockFetch).toHaveBeenCalledTimes(1);

    const second = await getCityWeather("Bengaluru", {
      fetchImpl: mockFetch,
      nowMs: t0 + 10 * 60 * 1000,
    });
    expect(second.cached).toBe(true);
    expect(mockFetch).toHaveBeenCalledTimes(1);

    const afterExpiry = await getCityWeather("Bengaluru", {
      fetchImpl: mockFetch,
      nowMs: t0 + 31 * 60 * 1000,
    });
    expect(afterExpiry.cached).toBe(false);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it("falls back gracefully on Open-Meteo timeout or error", async () => {
    clearWeatherCacheForTests();
    const failFetch = vi.fn<typeof fetch>(async () => {
      const err = new Error("Aborted");
      err.name = "TimeoutError";
      throw err;
    });

    const res = await getCityWeather("Mumbai", { fetchImpl: failFetch });
    expect(res.source).toBe("fallback");
    expect(res.condition).toBe("unavailable");
    expect(res.temperature_c).toBeNull();
  });

  it("tailors 4 chips for late-night, rainy weather, Hinglish, and avoids city×cuisine gaps", async () => {
    const emptyMem = {
      total_non_cancelled_orders: 0,
      average_spice_level: null,
      favorites: [],
      usual: null,
      usual_prompt: null,
    };
    const lateNight = getIstMealSlot(new Date("2026-12-22T19:00:00Z")); // 00:30 IST
    const chips = buildSuggestionChips({
      city: "Hyderabad",
      diet: "veg",
      defaultBudgetPaise: 30000,
      mealSlot: lateNight,
      weather: {
        city: "Hyderabad",
        temperature_c: 21,
        weather_code: 61,
        condition: "rainy",
        label: "21°C · Rainy",
        source: "open-meteo",
        cached: false,
        fetched_at: new Date().toISOString(),
      },
      memory: emptyMem,
      languageMode: "hinglish",
      lateNightCityNames: ["Tiffin Hub 10"],
    });
    expect(chips).toHaveLength(4);
    expect(chips.some((c) => c.category === "late_night")).toBe(true);
    expect(chips.some((c) => c.category === "weather")).toBe(true);
    expect(chips[0].prompt).toContain("Tiffin Hub 10");

    // Mumbai has 0 Desserts restaurants; chips must not suggest dessert.
    const mumChips = buildSuggestionChips({
      city: "Mumbai",
      diet: "veg",
      defaultBudgetPaise: null,
      mealSlot: getIstMealSlot(new Date("2026-12-23T15:00:00Z")), // Dinner
      weather: {
        city: "Mumbai",
        temperature_c: 35,
        weather_code: 0,
        condition: "clear",
        label: "35°C · Clear",
        source: "open-meteo",
        cached: false,
        fetched_at: new Date().toISOString(),
      },
      memory: emptyMem,
      languageMode: "en",
      lateNightCityNames: [],
    });
    expect(mumChips).toHaveLength(4);
    expect(mumChips.some((c) => c.prompt.toLowerCase().includes("dessert"))).toBe(false);
  });

  it("serves GET /api/suggestions with 12 late-night restaurants and requires auth", async () => {
    const unauth = await suggestionsGet(
      new Request("http://127.0.0.1:3000/api/suggestions")
    );
    expect(unauth.status).toBe(401);

    const { user, token } = await makeUserWithToken({ diet: "veg", city: "Hyderabad" });
    const res = await suggestionsGet(
      new Request("http://127.0.0.1:3000/api/suggestions?language_mode=hinglish", {
        headers: { Authorization: `Bearer ${token}` },
      })
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      data: {
        city: string;
        late_night: { total_network_count: number; hours_window: string; city_restaurants: unknown[] };
        chips: unknown[];
        weather: { source: string };
      };
    };
    expect(body.ok).toBe(true);
    expect(body.data.city).toBe("Hyderabad");
    expect(body.data.late_night.hours_window).toBe("18:00-02:00");
    expect(body.data.late_night.total_network_count).toBe(12);
    expect(body.data.late_night.city_restaurants.length).toBe(4);
    expect(body.data.chips).toHaveLength(4);
    expect(["open-meteo", "fallback"]).toContain(body.data.weather.source);

    const mem = await getUserPreferenceMemory(user.id);
    expect(mem.total_non_cancelled_orders).toBe(0);
  });
});
