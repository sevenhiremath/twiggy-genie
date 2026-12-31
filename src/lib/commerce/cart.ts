import { rupees } from "@/lib/food/pick";
import { and, eq, gt, isNull } from "drizzle-orm";
import { getDb, withDbReadRetry, withUserCartTx, type DbClient, type LockedCartRow } from "@/db";
import { cartItems, carts, dishes, orderConfirmations, orders, restaurants } from "@/db/schema";
import type { AuthUser } from "@/lib/auth/session";
import { MAX_CART_ITEM_QTY } from "@/lib/constants";
import { DomainError } from "@/lib/errors";
import { getAllergenConflicts } from "@/lib/guardrails/allergens";
import { isDietAllowed } from "@/lib/guardrails/diet";
import { computeCartEta, computeDistanceKm, computeTravelMinutes } from "@/lib/guardrails/eta";
import { sanitizeNotes } from "@/lib/guardrails/injection";
import {
  computePricingPaise,
  paiseToInr,
  toPricingBreakdownInr,
} from "@/lib/guardrails/pricing";
import type { AddToCartData, CartItemOut, ViewCartData } from "@/lib/mcp/schemas";

export interface AddToCartInput {
  restaurant_id: string;
  dish_id: string;
  quantity: number;
  notes?: string;
  mode?: "increment" | "set";
  replace_dish_id?: string;
  clear_existing?: boolean;
}

export interface ComputedCartItemInternal extends CartItemOut {
  unit_price_paise: number;
  line_total_paise: number;
  prep_minutes: number;
  is_available: boolean;
}

export interface ComputedCartState {
  restaurant: typeof restaurants.$inferSelect | null;
  items: ComputedCartItemInternal[];
  itemTotalPaise: number;
  distanceKm: number;
  travelMinutes: number;
  etaMinutes: number;
  pricingPaise: ReturnType<typeof computePricingPaise>;
  cartVersion: number;
  hasActiveConfirmation: boolean;
}

function assertValidQuantity(quantity: number): void {
  if (
    typeof quantity !== "number" ||
    !Number.isInteger(quantity) ||
    quantity < 1 ||
    quantity > MAX_CART_ITEM_QTY
  ) {
    throw new DomainError(
      "INVALID_ARGUMENT",
      `quantity must be an integer between 1 and ${MAX_CART_ITEM_QTY}.`,
      { details: { field: "quantity", max_quantity: MAX_CART_ITEM_QTY, received: quantity } }
    );
  }
}

export async function loadCartState(
  dbClient: DbClient,
  authUser: AuthUser,
  cartVersion: number,
  restaurantId: string | null
): Promise<ComputedCartState> {
  const joinedRows = await dbClient
    .select({
      quantity: cartItems.quantity,
      notes: cartItems.notes,
      dish: dishes,
    })
    .from(cartItems)
    .innerJoin(dishes, eq(cartItems.dishId, dishes.id))
    .where(eq(cartItems.userId, authUser.id))
    .orderBy(cartItems.dishId); // keeps dishes in place when a count changes

  const activeConfRows = await dbClient
    .select({ id: orderConfirmations.id })
    .from(orderConfirmations)
    .where(
      and(
        eq(orderConfirmations.userId, authUser.id),
        eq(orderConfirmations.used, false),
        isNull(orderConfirmations.invalidatedAt),
        gt(orderConfirmations.expiresAt, new Date())
      )
    )
    .limit(1);

  const hasActiveConfirmation = activeConfRows.length > 0;

  if (joinedRows.length === 0 || !restaurantId) {
    return {
      restaurant: null,
      items: [],
      itemTotalPaise: 0,
      distanceKm: 0,
      travelMinutes: 0,
      etaMinutes: 0,
      pricingPaise: computePricingPaise(0, 0),
      cartVersion,
      hasActiveConfirmation,
    };
  }

  const restRows = await dbClient
    .select()
    .from(restaurants)
    .where(eq(restaurants.id, restaurantId))
    .limit(1);
  const rest = restRows[0] ?? null;

  if (!rest) {
    return {
      restaurant: null,
      items: [],
      itemTotalPaise: 0,
      distanceKm: 0,
      travelMinutes: 0,
      etaMinutes: 0,
      pricingPaise: computePricingPaise(0, 0),
      cartVersion,
      hasActiveConfirmation,
    };
  }

  const items: ComputedCartItemInternal[] = joinedRows
    .map(({ quantity, notes, dish }) => {
      const lineTotalPaise = dish.pricePaise * quantity;
      return {
        dish_id: dish.id,
        name: dish.name,
        unit_price_paise: dish.pricePaise,
        unit_price_inr: paiseToInr(dish.pricePaise),
        quantity,
        line_total_paise: lineTotalPaise,
        line_total_inr: paiseToInr(lineTotalPaise),
        veg_type: dish.vegType,
        jain_friendly: dish.jainFriendly,
        spice_level: dish.spiceLevel,
        allergens: [...dish.allergens],
        notes,
        prep_minutes: dish.prepMinutes,
        is_available: dish.isAvailable,
      };
    })
    .sort((a, b) => a.dish_id.localeCompare(b.dish_id));

  const itemTotalPaise = items.reduce((sum, item) => sum + item.line_total_paise, 0);
  const distanceKm = computeDistanceKm(rest.lat, rest.lng, authUser.lat, authUser.lng);
  const travelMinutes = computeTravelMinutes(distanceKm);
  const etaMinutes = computeCartEta(
    items.map((i) => i.prep_minutes),
    travelMinutes
  );
  const pricingPaise = computePricingPaise(itemTotalPaise, distanceKm);

  return {
    restaurant: rest,
    items,
    itemTotalPaise,
    distanceKm,
    travelMinutes,
    etaMinutes,
    pricingPaise,
    cartVersion,
    hasActiveConfirmation,
  };
}

export function stripInternalCartItem(item: ComputedCartItemInternal): CartItemOut {
  return {
    dish_id: item.dish_id,
    name: item.name,
    unit_price_inr: item.unit_price_inr,
    quantity: item.quantity,
    line_total_inr: item.line_total_inr,
    veg_type: item.veg_type,
    jain_friendly: item.jain_friendly,
    spice_level: item.spice_level,
    allergens: item.allergens,
    notes: item.notes,
  };
}

async function invalidateActiveConfirmations(
  tx: DbClient,
  userId: string,
  now: Date
): Promise<boolean> {
  const invalidated = await tx
    .update(orderConfirmations)
    .set({ invalidatedAt: now })
    .where(
      and(
        eq(orderConfirmations.userId, userId),
        eq(orderConfirmations.used, false),
        isNull(orderConfirmations.invalidatedAt)
      )
    )
    .returning({ id: orderConfirmations.id });
  return invalidated.length > 0;
}

export async function viewCart(authUser: AuthUser): Promise<ViewCartData> {
  const cartRows = await withDbReadRetry(() =>
    getDb().select().from(carts).where(eq(carts.userId, authUser.id)).limit(1)
  );
  const cartRow = cartRows[0];
  const state = await withDbReadRetry(() =>
    loadCartState(getDb(), authUser, cartRow?.version ?? 1, cartRow?.restaurantId ?? null)
  );

  const empty = state.items.length === 0 || !state.restaurant;
  const budgetInr =
    authUser.defaultBudgetPaise === null ? null : paiseToInr(authUser.defaultBudgetPaise);
  const withinBudget =
    authUser.defaultBudgetPaise === null ||
    state.pricingPaise.grandTotalPaise <= authUser.defaultBudgetPaise;

  return {
    empty,
    restaurant: empty
      ? null
      : {
          id: state.restaurant!.id,
          name: state.restaurant!.name,
          city: state.restaurant!.city,
          is_open: state.restaurant!.isOpen,
          eta_minutes: state.etaMinutes,
        },
    items: state.items.map(stripInternalCartItem),
    pricing: toPricingBreakdownInr(state.pricingPaise),
    budget_inr: budgetInr,
    within_budget: withinBudget,
    cart_version: state.cartVersion,
    has_active_confirmation: state.hasActiveConfirmation,
  };
}

/** Set only for a friend adding to someone else's cart through a group link. */
export interface GuestAdd {
  name: string;
  linkCreatedAt: Date;
}

export function appendGuestNote(existing: string, name: string, quantity: number): string {
  const entry = `${name} ×${quantity}`;
  const next = existing ? `${existing}, ${entry}` : entry;
  return next.length <= 200 ? next : existing;
}

/**
 * Add a dish to the user's cart. Used by MCP, the web app and group links.
 * All steps share one transaction with the cart locked, so any failure leaves the cart as it was.
 */
export async function addToCart(
  authUser: AuthUser,
  input: AddToCartInput,
  guest?: GuestAdd
): Promise<AddToCartData> {
  assertValidQuantity(input.quantity);
  const notes = input.notes !== undefined ? sanitizeNotes(input.notes) : undefined;
  const clearExisting = input.clear_existing ?? false;
  const restaurantId = input.restaurant_id.trim();
  const dishId = input.dish_id.trim();
  if (!restaurantId || !dishId) {
    throw new DomainError("INVALID_ARGUMENT", "restaurant_id and dish_id are required.");
  }

  return withUserCartTx(authUser.id, async (tx, lockedCart) => {
    // 1. Check everything before changing anything.
    if (guest) await checkGroupLinkOpen(tx, authUser, lockedCart, restaurantId, guest);
    const { rest, dish } = await checkDishIsAllowed(tx, authUser, restaurantId, dishId);
    if (!clearExisting) checkSameRestaurant(lockedCart, rest.id);
    const existingItem = clearExisting ? undefined : await findCartItem(tx, authUser.id, dish.id);
    const newQty = input.mode === "set" ? input.quantity : (existingItem?.quantity ?? 0) + input.quantity;
    checkMaxQuantity(dish, newQty);

    // 2. Save the change. Any earlier preview stops being valid.
    if (clearExisting && lockedCart.restaurant_id !== null) {
      await tx.delete(cartItems).where(eq(cartItems.userId, authUser.id));
    }

    if (input.replace_dish_id && input.replace_dish_id !== dish.id) {
      await tx
        .delete(cartItems)
        .where(
          and(
            eq(cartItems.userId, authUser.id),
            eq(cartItems.dishId, input.replace_dish_id)
          )
        );
    }
    const oldNotes = existingItem?.notes ?? "";
    await saveCartItem(tx, authUser.id, dish.id, newQty,
      guest ? appendGuestNote(oldNotes, guest.name, input.quantity) : notes ?? oldNotes);

    const now = new Date();
    const nextVersion = lockedCart.version + 1;
    await tx
      .update(carts)
      .set({
        restaurantId: rest.id,
        version: nextVersion,
        updatedAt: now,
      })
      .where(eq(carts.userId, authUser.id));
    const invalidated = await invalidateActiveConfirmations(tx, authUser.id, now);

    // 3. Check the new total. Going over a budget set in chat undoes the change.
    const state = await loadCartState(tx, authUser, nextVersion, rest.id);
    const budget = checkBudget(authUser, state.pricingPaise.grandTotalPaise);

    return {
      cart: {
        restaurant_id: rest.id,
        restaurant_name: rest.name,
        city: rest.city,
        items: state.items.map(stripInternalCartItem),
        pricing: toPricingBreakdownInr(state.pricingPaise),
        version: nextVersion,
      },
      budget_inr: budget.budgetInr,
      within_budget: budget.withinBudget,
      invalidated_confirmation_id: invalidated,
      warnings: budget.warnings,
    };
  });
}

/** Checked under the cart lock, so a friend cannot slip a dish in while the host is ordering. */
async function checkGroupLinkOpen(
  tx: DbClient,
  authUser: AuthUser,
  lockedCart: LockedCartRow,
  restaurantId: string,
  guest: GuestAdd
): Promise<void> {
  const [placed] = await tx.select({ id: orders.id }).from(orders)
    .where(and(eq(orders.userId, authUser.id), gt(orders.placedAt, guest.linkCreatedAt))).limit(1);
  if (placed || lockedCart.restaurant_id !== restaurantId) {
    throw new DomainError("INVALID_ARGUMENT",
      placed ? "This group order has already been placed." : "The host cleared or changed this cart. Ask for a new link.");
  }
}

/** The restaurant must be open and in the user's city, and the dish safe for their diet and allergies. */
async function checkDishIsAllowed(
  tx: DbClient,
  authUser: AuthUser,
  restaurantId: string,
  dishId: string
) {
  const restRows = await tx
    .select()
    .from(restaurants)
    .where(eq(restaurants.id, restaurantId))
    .limit(1);
  const rest = restRows[0];
  if (!rest) {
    throw new DomainError("NOT_FOUND", `Restaurant '${restaurantId}' was not found.`);
  }
  if (rest.city !== authUser.city) {
    throw new DomainError(
      "CITY_MISMATCH",
      `Restaurant '${rest.id}' is in ${rest.city}, which does not match your city (${authUser.city}).`,
      { details: { restaurant_id: rest.id, restaurant_city: rest.city, user_city: authUser.city } }
    );
  }
  if (!rest.isOpen) {
    throw new DomainError(
      "RESTAURANT_CLOSED",
      `Restaurant '${rest.name}' (${rest.id}) is currently closed.`,
      { details: { restaurant_id: rest.id, restaurant_name: rest.name } }
    );
  }

  const dishRows = await tx
    .select()
    .from(dishes)
    .where(eq(dishes.id, dishId))
    .limit(1);
  const dish = dishRows[0];
  if (!dish || dish.restaurantId !== rest.id) {
    throw new DomainError(
      "NOT_FOUND",
      `Dish '${dishId}' was not found at restaurant '${rest.id}'.`,
      { details: { restaurant_id: rest.id, dish_id: dishId } }
    );
  }
  if (!dish.isAvailable) {
    throw new DomainError("NOT_FOUND", `Dish '${dish.name}' (${dish.id}) is currently unavailable.`, {
      details: { dish_id: dish.id },
    });
  }

  if (!isDietAllowed(authUser.diet, dish)) {
    throw new DomainError(
      "DIET_VIOLATION",
      `Dish '${dish.name}' (${dish.vegType}, jain_friendly=${dish.jainFriendly}) is not allowed for your '${authUser.diet}' diet.`,
      {
        details: {
          dish_id: dish.id,
          dish_name: dish.name,
          user_diet: authUser.diet,
          veg_type: dish.vegType,
          jain_friendly: dish.jainFriendly,
        },
      }
    );
  }

  const allergenConflicts = getAllergenConflicts(authUser.allergens, dish);
  if (allergenConflicts.length > 0) {
    throw new DomainError(
      "ALLERGEN_CONFLICT",
      `Dish '${dish.name}' conflicts with your allergens: ${allergenConflicts.join(", ")}.`,
      {
        details: {
          dish_id: dish.id,
          dish_name: dish.name,
          matched_allergens: allergenConflicts,
        },
      }
    );
  }
  return { rest, dish };
}

/** A cart holds dishes from one restaurant only. */
function checkSameRestaurant(lockedCart: LockedCartRow, restaurantId: string): void {
  if (
    lockedCart.restaurant_id !== null &&
    lockedCart.restaurant_id !== restaurantId
  ) {
    throw new DomainError(
      "MIXED_RESTAURANT_CART",
      `Your cart already contains items from restaurant '${lockedCart.restaurant_id}'. Clear it first or retry with clear_existing: true.`,
      {
        details: {
          existing_restaurant_id: lockedCart.restaurant_id,
          requested_restaurant_id: restaurantId,
        },
      }
    );
  }
}

async function findCartItem(tx: DbClient, userId: string, dishId: string) {
  const existingRows = await tx
    .select()
    .from(cartItems)
    .where(and(eq(cartItems.userId, userId), eq(cartItems.dishId, dishId)))
    .limit(1);
  return existingRows[0];
}

function checkMaxQuantity(dish: typeof dishes.$inferSelect, newQty: number): void {
  if (newQty > MAX_CART_ITEM_QTY) {
    throw new DomainError(
      "INVALID_ARGUMENT",
      `Cannot exceed ${MAX_CART_ITEM_QTY} units of '${dish.name}' in the cart (requested total: ${newQty}).`,
      {
        details: {
          field: "quantity",
          max_quantity: MAX_CART_ITEM_QTY,
          requested_total: newQty,
        },
      }
    );
  }
}

async function saveCartItem(
  tx: DbClient,
  userId: string,
  dishId: string,
  quantity: number,
  notes: string
): Promise<void> {
  await tx
    .insert(cartItems)
    .values({ userId, dishId, quantity, notes })
    .onConflictDoUpdate({
      target: [cartItems.userId, cartItems.dishId],
      set: { quantity, notes },
    });
}

/** Over a budget typed in chat: refuse. Over the profile budget: only warn, and block at preview. */
function checkBudget(authUser: AuthUser, totalPaise: number) {
  const budgetInr =
    authUser.defaultBudgetPaise === null ? null : paiseToInr(authUser.defaultBudgetPaise);
  const withinBudget =
    authUser.defaultBudgetPaise === null ||
    totalPaise <= authUser.defaultBudgetPaise;

  if (authUser.chatBudgetPaise !== undefined &&
      totalPaise > authUser.chatBudgetPaise) {
    // This runs inside the transaction, so even a restaurant swap is rolled back.
    throw new DomainError("BUDGET_EXCEEDED", `That would bring the total to ${rupees(paiseToInr(totalPaise))} with delivery and GST, over your ${rupees(paiseToInr(authUser.chatBudgetPaise))} budget. Your cart is unchanged. To raise it, reply with a new budget, like "budget ₹${Math.ceil(totalPaise / 10_000) * 100}".`);
  }
  const warnings: string[] = [];
  if (!withinBudget && budgetInr !== null) {
    warnings.push(
      `Cart total ₹${paiseToInr(totalPaise)} exceeds your budget of ₹${budgetInr}. Adjust quantity or swap dishes before preview_order.`
    );
  }
  return { budgetInr, withinBudget, warnings };
}

export async function updateCartItem(
  authUser: AuthUser,
  dishId: string,
  input: { quantity: number; notes?: string }
): Promise<ViewCartData> {
  assertValidQuantity(input.quantity);
  const sanitizedNotes = input.notes !== undefined ? sanitizeNotes(input.notes) : undefined;

  return withUserCartTx(authUser.id, async (tx, lockedCart) => {
    const existingRows = await tx
      .select()
      .from(cartItems)
      .where(and(eq(cartItems.userId, authUser.id), eq(cartItems.dishId, dishId)))
      .limit(1);
    const existing = existingRows[0];
    if (!existing) {
      throw new DomainError("NOT_FOUND", `Dish '${dishId}' is not in your cart.`);
    }

    await tx
      .update(cartItems)
      .set({
        quantity: input.quantity,
        ...(sanitizedNotes !== undefined ? { notes: sanitizedNotes } : {}),
      })
      .where(and(eq(cartItems.userId, authUser.id), eq(cartItems.dishId, dishId)));

    const now = new Date();
    const nextVersion = lockedCart.version + 1;
    await tx
      .update(carts)
      .set({ version: nextVersion, updatedAt: now })
      .where(eq(carts.userId, authUser.id));

    await invalidateActiveConfirmations(tx, authUser.id, now);
    const state = await loadCartState(tx, authUser, nextVersion, lockedCart.restaurant_id);
    const budgetInr =
      authUser.defaultBudgetPaise === null ? null : paiseToInr(authUser.defaultBudgetPaise);
    const withinBudget =
      authUser.defaultBudgetPaise === null ||
      state.pricingPaise.grandTotalPaise <= authUser.defaultBudgetPaise;

    return {
      empty: state.items.length === 0 || !state.restaurant,
      restaurant: state.restaurant
        ? {
            id: state.restaurant.id,
            name: state.restaurant.name,
            city: state.restaurant.city,
            is_open: state.restaurant.isOpen,
            eta_minutes: state.etaMinutes,
          }
        : null,
      items: state.items.map(stripInternalCartItem),
      pricing: toPricingBreakdownInr(state.pricingPaise),
      budget_inr: budgetInr,
      within_budget: withinBudget,
      cart_version: nextVersion,
      has_active_confirmation: false,
    };
  });
}

export async function removeCartItem(
  authUser: AuthUser,
  dishId: string
): Promise<ViewCartData> {
  return withUserCartTx(authUser.id, async (tx, lockedCart) => {
    const deleted = await tx
      .delete(cartItems)
      .where(and(eq(cartItems.userId, authUser.id), eq(cartItems.dishId, dishId)))
      .returning({ dishId: cartItems.dishId });

    if (deleted.length === 0) {
      throw new DomainError("NOT_FOUND", `Dish '${dishId}' is not in your cart.`);
    }

    const remaining = await tx
      .select({ dishId: cartItems.dishId })
      .from(cartItems)
      .where(eq(cartItems.userId, authUser.id))
      .limit(1);

    const nextRestaurantId = remaining.length > 0 ? lockedCart.restaurant_id : null;
    const now = new Date();
    const nextVersion = lockedCart.version + 1;

    await tx
      .update(carts)
      .set({
        restaurantId: nextRestaurantId,
        version: nextVersion,
        updatedAt: now,
      })
      .where(eq(carts.userId, authUser.id));

    await invalidateActiveConfirmations(tx, authUser.id, now);
    const state = await loadCartState(tx, authUser, nextVersion, nextRestaurantId);
    const budgetInr =
      authUser.defaultBudgetPaise === null ? null : paiseToInr(authUser.defaultBudgetPaise);
    const withinBudget =
      authUser.defaultBudgetPaise === null ||
      state.pricingPaise.grandTotalPaise <= authUser.defaultBudgetPaise;

    return {
      empty: state.items.length === 0 || !state.restaurant,
      restaurant: state.restaurant
        ? {
            id: state.restaurant.id,
            name: state.restaurant.name,
            city: state.restaurant.city,
            is_open: state.restaurant.isOpen,
            eta_minutes: state.etaMinutes,
          }
        : null,
      items: state.items.map(stripInternalCartItem),
      pricing: toPricingBreakdownInr(state.pricingPaise),
      budget_inr: budgetInr,
      within_budget: withinBudget,
      cart_version: nextVersion,
      has_active_confirmation: false,
    };
  });
}

export async function clearCart(authUser: AuthUser): Promise<ViewCartData> {
  return withUserCartTx(authUser.id, async (tx, lockedCart) => {
    await tx.delete(cartItems).where(eq(cartItems.userId, authUser.id));
    const now = new Date();
    const nextVersion = lockedCart.version + 1;
    await tx
      .update(carts)
      .set({
        restaurantId: null,
        version: nextVersion,
        updatedAt: now,
      })
      .where(eq(carts.userId, authUser.id));

    await invalidateActiveConfirmations(tx, authUser.id, now);
    const budgetInr =
      authUser.defaultBudgetPaise === null ? null : paiseToInr(authUser.defaultBudgetPaise);

    return {
      empty: true,
      restaurant: null,
      items: [],
      pricing: toPricingBreakdownInr(computePricingPaise(0, 0)),
      budget_inr: budgetInr,
      within_budget: true,
      cart_version: nextVersion,
      has_active_confirmation: false,
    };
  });
}
