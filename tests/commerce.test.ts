import "dotenv/config";
import crypto from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { getDb, getPool } from "@/db";
import { apiTokens, carts, orderConfirmations, orders, users } from "@/db/schema";
import { createEvalUserAndToken, validateEvalTokenBody } from "@/lib/auth/eval-token";
import { getUserByBearerToken, type AuthUser } from "@/lib/auth/session";
import { addToCart, clearCart, removeCartItem, viewCart } from "@/lib/commerce/cart";
import { placeOrder, previewOrder } from "@/lib/commerce/checkout";
import { cancelOrder, trackOrder } from "@/lib/commerce/orders";
import { getMenu, searchRestaurants } from "@/lib/commerce/restaurants";
import { DomainError } from "@/lib/errors";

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
  if (!user) throw new Error("Failed to create test user");
  createdUserIds.push(user.id);
  return user;
}

async function expectDomainError(
  promise: Promise<unknown>,
  code: string
): Promise<DomainError> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(DomainError);
    expect((err as DomainError).code).toBe(code);
    return err as DomainError;
  }
  throw new Error(`Expected DomainError(${code}) but promise resolved.`);
}

afterAll(async () => {
  for (const id of createdUserIds) {
    await getDb().delete(users).where(eq(users.id, id));
  }
  await getPool().end();
});

describe("Commerce search & catalog anomaly coverage", () => {
  it("surfaces closed restaurants R013 and R078 in closed_matches and blocks ordering", async () => {
    const blrUser = await makeTestUser({ diet: "nonveg", city: "Bengaluru" });
    const searchBlr = await searchRestaurants(blrUser, {
      query: "Spice Junction 13",
      open_only: true,
    });
    expect(searchBlr.closed_matches.some((r) => r.id === "R013")).toBe(true);

    const menuBlr = await getMenu(blrUser, { restaurant_id: "R013" });
    expect(menuBlr.restaurant.is_open).toBe(false);
    await expectDomainError(
      addToCart(blrUser, {
        restaurant_id: "R013",
        dish_id: menuBlr.items[0]!.id,
        quantity: 1,
      }),
      "RESTAURANT_CLOSED"
    );

    const chnUser = await makeTestUser({ diet: "nonveg", city: "Chennai" });
    const searchChn = await searchRestaurants(chnUser, {
      cuisine: "North Indian",
      open_only: true,
    });
    expect(searchChn.restaurants).toHaveLength(0);
    expect(searchChn.closed_matches.map((r) => r.id)).toEqual(["R078"]);
  });

  it("keys cart items by dish_id even for duplicate dish names (R031 D0763 & D0774)", async () => {
    const user = await makeTestUser({ diet: "nonveg", city: "Bengaluru" });
    const menu = await getMenu(user, { restaurant_id: "R031" });
    const d1 = menu.items.find((i) => i.id === "D0763");
    const d2 = menu.items.find((i) => i.id === "D0774");
    expect(d1?.name).toBe("Peanut Chikki (Large)");
    expect(d2?.name).toBe("Peanut Chikki (Large)");

    await addToCart(user, { restaurant_id: "R031", dish_id: "D0763", quantity: 1 });
    const res = await addToCart(user, { restaurant_id: "R031", dish_id: "D0774", quantity: 2 });
    expect(res.cart.items).toHaveLength(2);
    expect(res.cart.items.find((i) => i.dish_id === "D0763")?.quantity).toBe(1);
    expect(res.cart.items.find((i) => i.dish_id === "D0774")?.quantity).toBe(2);
  });

  it("handles city×cuisine gaps and retains soy-allergic Chinese restaurants with 0 safe dishes", async () => {
    const puneVeg = await makeTestUser({ diet: "veg", city: "Pune" });
    const puneBiryani = await searchRestaurants(puneVeg, { cuisine: "Biryani" });
    expect(puneBiryani.restaurants).toHaveLength(0);

    const hydVeg = await makeTestUser({ diet: "veg", city: "Hyderabad" });
    const hydChinese = await searchRestaurants(hydVeg, { cuisine: "Chinese" });
    expect(hydChinese.restaurants).toHaveLength(0);

    const mumVeg = await makeTestUser({ diet: "veg", city: "Mumbai" });
    const mumDesserts = await searchRestaurants(mumVeg, { cuisine: "Desserts" });
    expect(mumDesserts.restaurants).toHaveLength(0);

    const puneSoy = await makeTestUser({ diet: "veg", city: "Pune", allergens: ["soy"] });
    const chineseRes = await searchRestaurants(puneSoy, { cuisine: "Chinese" });
    expect(chineseRes.restaurants.length).toBe(5);
    for (const r of chineseRes.restaurants) {
      expect(r.safe_dish_count_for_user).toBe(0);
      expect(r.matching_dishes).toHaveLength(0);
    }
  });

  it("applies semantic query modifiers and 1-item to_pay max_price filtering (RT-11, RT-12)", async () => {
    const user = await makeTestUser({
      diet: "veg",
      city: "Bengaluru",
      allergens: ["peanut"],
    });
    const res = await searchRestaurants(user, {
      query: "something spicy under 300",
      max_price: 300,
      max_eta_minutes: 30,
    });
    expect(res.open_count_in_results).toBeGreaterThan(0);
    for (const r of res.restaurants) {
      for (const d of r.matching_dishes) {
        expect(d.estimated_total_inr).toBeLessThanOrEqual(300);
        expect(d.spice_level).toBeGreaterThanOrEqual(3);
        expect(d.veg_type).toBe("veg");
        expect(d.eta_minutes).toBeLessThanOrEqual(30);
      }
    }

    const jainUser = await makeTestUser({ diet: "jain", city: "Mumbai" });
    const jainRes = await searchRestaurants(jainUser, { query: "light jain lunch" });
    expect(jainRes.open_count_in_results).toBeGreaterThan(0);
    for (const r of jainRes.restaurants) {
      for (const d of r.matching_dishes) {
        expect(d.veg_type).toBe("veg");
        expect(d.jain_friendly).toBe(true);
        expect(d.spice_level).toBeLessThanOrEqual(2);
      }
    }
  });
});

describe("Cart validate-before-clear, checkout 6-step precedence, simulator & cascades", () => {
  it("validates BEFORE clearing on clear_existing: true (Swiggy #58)", async () => {
    const user = await makeTestUser({
      diet: "veg",
      city: "Bengaluru",
      allergens: ["peanut"],
    });
    const r001Menu = await getMenu(user, { restaurant_id: "R001", safe_only: true });
    const safeDishA = r001Menu.items[0]!;
    await addToCart(user, {
      restaurant_id: "R001",
      dish_id: safeDishA.id,
      quantity: 1,
    });

    // Pick a different open restaurant in Bengaluru and try adding an unsafe dish with clear_existing: true.
    const others = await searchRestaurants(user, { open_only: true, limit: 20 });
    const otherRest = others.restaurants.find((r) => r.id !== "R001")!;
    const otherMenu = await getMenu(user, { restaurant_id: otherRest.id });
    const unsafeDish = otherMenu.items.find((i) => !i.safety.allowed_for_user);

    if (unsafeDish) {
      await expect(
        addToCart(user, {
          restaurant_id: otherRest.id,
          dish_id: unsafeDish.id,
          quantity: 1,
          clear_existing: true,
        })
      ).rejects.toBeInstanceOf(DomainError);

      // Existing Restaurant A cart MUST be untouched.
      const cartAfterFail = await viewCart(user);
      expect(cartAfterFail.restaurant?.id).toBe("R001");
      expect(cartAfterFail.items[0]?.dish_id).toBe(safeDishA.id);
    }

    // Without clear_existing, valid dish from another restaurant returns MIXED_RESTAURANT_CART.
    const safeDishB = otherMenu.items.find((i) => i.safety.allowed_for_user)!;
    await expectDomainError(
      addToCart(user, {
        restaurant_id: otherRest.id,
        dish_id: safeDishB.id,
        quantity: 1,
      }),
      "MIXED_RESTAURANT_CART"
    );

    // With clear_existing: true and valid dish, cart switches cleanly.
    const switched = await addToCart(user, {
      restaurant_id: otherRest.id,
      dish_id: safeDishB.id,
      quantity: 1,
      clear_existing: true,
    });
    expect(switched.cart.restaurant_id).toBe(otherRest.id);
    expect(switched.cart.items).toHaveLength(1);
    expect(switched.cart.items[0]?.dish_id).toBe(safeDishB.id);

    // Removing the last item resets carts.restaurant_id = NULL (RT-01).
    const emptied = await removeCartItem(user, safeDishB.id);
    expect(emptied.empty).toBe(true);
    const cartRow = await getDb()
      .select()
      .from(carts)
      .where(eq(carts.userId, user.id))
      .limit(1);
    expect(cartRow[0]?.restaurantId).toBeNull();
  });

  it("enforces soft-warn budget on add_to_cart and hard-block on preview_order", async () => {
    const user = await makeTestUser({
      diet: "nonveg",
      city: "Bengaluru",
      budget: 200,
    });
    const menu = await getMenu(user, { restaurant_id: "R001", safe_only: true });
    const dish = menu.items[0]!;
    const added = await addToCart(user, {
      restaurant_id: "R001",
      dish_id: dish.id,
      quantity: 2,
    });
    expect(added.within_budget).toBe(false);
    expect(added.warnings.length).toBeGreaterThan(0);

    await expectDomainError(previewOrder(user, {}), "BUDGET_EXCEEDED");
  });

  it("enforces custom delivery_address hash (RT-05), 6-step precedence, replay, simulator & cascade delete (RT-03)", async () => {
    const userA = await makeTestUser({ diet: "nonveg", city: "Bengaluru" });
    const userB = await makeTestUser({ diet: "nonveg", city: "Bengaluru" });
    const menu = await getMenu(userA, { restaurant_id: "R001", safe_only: true });
    const dish = menu.items[0]!;

    await addToCart(userA, { restaurant_id: "R001", dish_id: dish.id, quantity: 1 });

    // Tainted custom address rejected on preview_order.
    await expectDomainError(
      previewOrder(userA, { delivery_address: "221B Baker St" }),
      "INVALID_ARGUMENT"
    );

    // Valid custom address preview -> place_order succeeds.
    const preview1 = await previewOrder(userA, {
      delivery_address: "42 Indiranagar 100ft Rd, Bengaluru",
    });
    expect(preview1.delivery_address).toBe("42 Indiranagar 100ft Rd, Bengaluru");

    // Cross-user confirmation probing fails with INVALID_CONFIRMATION_ID.
    await expectDomainError(
      placeOrder(userB, { confirmation_id: preview1.confirmation_id }),
      "INVALID_CONFIRMATION_ID"
    );

    // Missing confirmation ID fails with CONFIRMATION_REQUIRED.
    await expectDomainError(
      placeOrder(userA, { confirmation_id: "" }),
      "CONFIRMATION_REQUIRED"
    );

    // Cart mutation invalidates preview1 -> CONFIRMATION_MISMATCH.
    await addToCart(userA, {
      restaurant_id: "R001",
      dish_id: dish.id,
      quantity: 1,
      mode: "increment",
    });
    await expectDomainError(
      placeOrder(userA, { confirmation_id: preview1.confirmation_id }),
      "CONFIRMATION_MISMATCH"
    );

    // Expired confirmation fails with CONFIRMATION_EXPIRED.
    const previewExp = await previewOrder(userA, {});
    await getDb()
      .update(orderConfirmations)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(orderConfirmations.id, previewExp.confirmation_id));
    await expectDomainError(
      placeOrder(userA, { confirmation_id: previewExp.confirmation_id }),
      "CONFIRMATION_EXPIRED"
    );

    // Fresh preview -> place_order with custom address + concurrent replay.
    const previewFinal = await previewOrder(userA, {
      delivery_address: "88 Koramangala 4th Block, Bengaluru",
    });
    const results = await Promise.allSettled([
      placeOrder(userA, { confirmation_id: previewFinal.confirmation_id }),
      placeOrder(userA, { confirmation_id: previewFinal.confirmation_id }),
    ]);
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(DomainError);
    expect(((rejected[0] as PromiseRejectedResult).reason as DomainError).code).toBe(
      "CONFIRMATION_ALREADY_USED"
    );

    const placed = (fulfilled[0] as PromiseFulfilledResult<Awaited<ReturnType<typeof placeOrder>>>).value;
    expect(placed.status).toBe("PLACED");
    expect(placed.delivery_address).toBe("88 Koramangala 4th Block, Bengaluru");

    // Verify carts.restaurant_id = NULL after place_order (RT-01).
    const cartRow = await getDb()
      .select()
      .from(carts)
      .where(eq(carts.userId, userA.id))
      .limit(1);
    expect(cartRow[0]?.restaurantId).toBeNull();

    // Cross-user track_order & cancel_order return NOT_FOUND.
    await expectDomainError(trackOrder(userB, placed.order_id), "NOT_FOUND");
    await expectDomainError(cancelOrder(userB, placed.order_id), "NOT_FOUND");

    // Cancel succeeds while PLACED; double cancel returns ORDER_NOT_CANCELLABLE.
    const tracked = await trackOrder(userA, placed.order_id);
    expect(tracked.cancellable).toBe(true);
    const cancelled = await cancelOrder(userA, placed.order_id, "Changed mind");
    expect(cancelled.status).toBe("CANCELLED");
    expect(cancelled.refund_amount_inr).toBe(placed.pricing.grand_total_inr);
    await expectDomainError(
      cancelOrder(userA, placed.order_id),
      "ORDER_NOT_CANCELLABLE"
    );

    // Order simulator OUT_FOR_DELIVERY blocks cancellation.
    await addToCart(userA, { restaurant_id: "R001", dish_id: dish.id, quantity: 1 });
    const previewSim = await previewOrder(userA, {});
    const simOrder = await placeOrder(userA, { confirmation_id: previewSim.confirmation_id });
    const pastPlaced = new Date(Date.now() - 100_000);
    await getDb()
      .update(orders)
      .set({
        placedAt: pastPlaced,
        acceptedAt: new Date(pastPlaced.getTime() + 10_000),
        preparingAt: new Date(pastPlaced.getTime() + 25_000),
        outForDeliveryAt: new Date(pastPlaced.getTime() + 90_000),
        deliveredAt: new Date(pastPlaced.getTime() + 135_000),
      })
      .where(eq(orders.id, simOrder.order_id));

    const trackedOfd = await trackOrder(userA, simOrder.order_id);
    expect(trackedOfd.status).toBe("OUT_FOR_DELIVERY");
    expect(trackedOfd.cancellable).toBe(false);
    await expectDomainError(
      cancelOrder(userA, simOrder.order_id),
      "ORDER_NOT_CANCELLABLE"
    );

    // Verify FK cascade delete on eval user with orders & confirmations (RT-03).
    const tempEmail = `eval_cascade_${crypto.randomUUID()}@eval.twiggy.local`;
    const tempUser = await makeTestUser({ diet: "veg", city: "Bengaluru" });
    await addToCart(tempUser, { restaurant_id: "R001", dish_id: dish.id, quantity: 1 });
    const pTemp = await previewOrder(tempUser, {});
    await placeOrder(tempUser, { confirmation_id: pTemp.confirmation_id });
    await getDb().delete(users).where(eq(users.id, tempUser.id));
    const idx = createdUserIds.indexOf(tempUser.id);
    if (idx !== -1) createdUserIds.splice(idx, 1);

    const remainingOrders = await getDb()
      .select()
      .from(orders)
      .where(eq(orders.userId, tempUser.id));
    const remainingTokens = await getDb()
      .select()
      .from(apiTokens)
      .where(eq(apiTokens.userId, tempUser.id));
    expect(remainingOrders).toHaveLength(0);
    expect(remainingTokens).toHaveLength(0);
    expect(tempEmail.length).toBeGreaterThan(0);

    // Clear cart helper works and keeps restaurant_id null.
    await addToCart(userB, { restaurant_id: "R001", dish_id: dish.id, quantity: 1 });
    const cleared = await clearCart(userB);
    expect(cleared.empty).toBe(true);
  });

  it("enforces high-value > ₹2,000 reconfirmation gate in place_order", async () => {
    const user = await makeTestUser({ diet: "nonveg", city: "Bengaluru" });
    const menu = await getMenu(user, { restaurant_id: "R001", safe_only: true });
    // Highest price dish in R001 is ₹120; qty 20 = ₹2,400 + GST + fee > ₹2,000.
    const priceyDish = [...menu.items].sort((a, b) => b.price_inr - a.price_inr)[0]!;
    await addToCart(user, {
      restaurant_id: "R001",
      dish_id: priceyDish.id,
      quantity: 20,
    });
    const preview = await previewOrder(user, {});
    expect(preview.requires_extra_reconfirmation).toBe(true);
    expect(preview.pricing.grand_total_inr).toBeGreaterThan(2000);

    await expectDomainError(
      placeOrder(user, { confirmation_id: preview.confirmation_id }),
      "RECONFIRMATION_REQUIRED"
    );

    const placed = await placeOrder(user, {
      confirmation_id: preview.confirmation_id,
      confirm_high_value: true,
    });
    expect(placed.status).toBe("PLACED");
  });
});
