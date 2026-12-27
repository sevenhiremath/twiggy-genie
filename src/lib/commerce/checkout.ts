import crypto from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import type { PoolClient } from "pg";
import { withUserCartTx, type DbClient } from "@/db";
import {
  cartItems,
  carts,
  orderConfirmations,
  orders,
  type SnapshotOrderItem,
} from "@/db/schema";
import type { AuthUser } from "@/lib/auth/session";
import {
  CONFIRMATION_TTL_MS,
  HIGH_VALUE_ORDER_THRESHOLD_PAISE,
  ORDER_SIMULATOR_OFFSETS_SEC,
} from "@/lib/constants";
import { DomainError } from "@/lib/errors";
import { getAllergenConflicts } from "@/lib/guardrails/allergens";
import { isDietAllowed } from "@/lib/guardrails/diet";
import { assertDeliveryAddressNotTainted } from "@/lib/guardrails/injection";
import {
  computeCartHash,
  paiseToInr,
  requiresHighValueReconfirmation,
  toPricingBreakdownInr,
} from "@/lib/guardrails/pricing";
import type { PlaceOrderData, PreviewOrderData } from "@/lib/mcp/schemas";
import { loadCartState, stripInternalCartItem, type ComputedCartState } from "./cart";

export interface PreviewOrderInput {
  delivery_address?: string;
}

export interface PlaceOrderInput {
  confirmation_id?: string;
  confirm_high_value?: boolean;
}

function assertCartItemsValid(authUser: AuthUser, state: ComputedCartState): void {
  if (!state.restaurant || state.items.length === 0) {
    throw new DomainError("EMPTY_CART", "Your cart is empty.");
  }
  if (state.restaurant.city !== authUser.city) {
    throw new DomainError(
      "CITY_MISMATCH",
      `Restaurant '${state.restaurant.id}' is in ${state.restaurant.city}, which does not match your city (${authUser.city}).`
    );
  }
  if (!state.restaurant.isOpen) {
    throw new DomainError(
      "RESTAURANT_CLOSED",
      `Restaurant '${state.restaurant.name}' (${state.restaurant.id}) is currently closed.`
    );
  }
  for (const item of state.items) {
    if (!item.is_available) {
      throw new DomainError("NOT_FOUND", `Dish '${item.name}' (${item.dish_id}) is no longer available.`);
    }
    if (!isDietAllowed(authUser.diet, { vegType: item.veg_type, jainFriendly: item.jain_friendly })) {
      throw new DomainError(
        "DIET_VIOLATION",
        `Dish '${item.name}' is not allowed for your '${authUser.diet}' diet.`,
        { details: { dish_id: item.dish_id, user_diet: authUser.diet } }
      );
    }
    const conflicts = getAllergenConflicts(authUser.allergens, {
      name: item.name,
      allergens: item.allergens,
    });
    if (conflicts.length > 0) {
      throw new DomainError(
        "ALLERGEN_CONFLICT",
        `Dish '${item.name}' conflicts with your allergens: ${conflicts.join(", ")}.`,
        { details: { dish_id: item.dish_id, matched_allergens: conflicts } }
      );
    }
  }
}

export async function previewOrder(
  authUser: AuthUser,
  input: PreviewOrderInput = {}
): Promise<PreviewOrderData> {
  // Validate optional custom delivery_address against catalog-taint injection cache before opening transaction.
  const resolvedAddress =
    input.delivery_address !== undefined
      ? await assertDeliveryAddressNotTainted(input.delivery_address)
      : authUser.address.trim();

  return withUserCartTx(authUser.id, async (tx, lockedCart) => {
    const state = await loadCartState(tx, authUser, lockedCart.version, lockedCart.restaurant_id);
    assertCartItemsValid(authUser, state);

    const rest = state.restaurant!;
    const requiresExtra = requiresHighValueReconfirmation(state.pricingPaise.grandTotalPaise);

    if (
      authUser.defaultBudgetPaise !== null &&
      state.pricingPaise.grandTotalPaise > authUser.defaultBudgetPaise
    ) {
      throw new DomainError(
        "BUDGET_EXCEEDED",
        `Order total ₹${paiseToInr(state.pricingPaise.grandTotalPaise)} exceeds your budget of ₹${paiseToInr(authUser.defaultBudgetPaise)}.`,
        {
          details: {
            grand_total_inr: paiseToInr(state.pricingPaise.grandTotalPaise),
            budget_inr: paiseToInr(authUser.defaultBudgetPaise),
            requires_extra_reconfirmation: requiresExtra,
          },
        }
      );
    }

    const cartHash = computeCartHash({
      userId: authUser.id,
      city: authUser.city,
      restaurantId: rest.id,
      deliveryAddress: resolvedAddress,
      grandTotalPaise: state.pricingPaise.grandTotalPaise,
      items: state.items.map((i) => ({
        dish_id: i.dish_id,
        quantity: i.quantity,
        unit_price_paise: i.unit_price_paise,
      })),
    });

    const now = new Date();
    const expiresAt = new Date(now.getTime() + CONFIRMATION_TTL_MS);
    const confirmationId = `conf_${crypto.randomBytes(16).toString("hex")}`;

    const snapshot: SnapshotOrderItem[] = state.items.map((i) => ({
      dish_id: i.dish_id,
      name: i.name,
      quantity: i.quantity,
      unit_price_paise: i.unit_price_paise,
      unit_price_inr: i.unit_price_inr,
      line_total_paise: i.line_total_paise,
      line_total_inr: i.line_total_inr,
      veg_type: i.veg_type,
      jain_friendly: i.jain_friendly,
      spice_level: i.spice_level,
      prep_minutes: i.prep_minutes,
      allergens: i.allergens,
      notes: i.notes,
    }));

    // Invalidate any prior active confirmation rows for this user.
    await tx
      .update(orderConfirmations)
      .set({ invalidatedAt: now })
      .where(
        and(
          eq(orderConfirmations.userId, authUser.id),
          eq(orderConfirmations.used, false),
          isNull(orderConfirmations.invalidatedAt)
        )
      );

    await tx.insert(orderConfirmations).values({
      id: confirmationId,
      userId: authUser.id,
      restaurantId: rest.id,
      cartVersion: lockedCart.version,
      cartHash,
      cartSnapshot: snapshot,
      deliveryAddress: resolvedAddress,
      itemTotalPaise: state.pricingPaise.itemTotalPaise,
      deliveryFeePaise: state.pricingPaise.deliveryFeePaise,
      taxesPaise: state.pricingPaise.taxesPaise,
      grandTotalPaise: state.pricingPaise.grandTotalPaise,
      etaMinutes: state.etaMinutes,
      requiresExtraReconfirmation: requiresExtra,
      expiresAt,
      used: false,
      invalidatedAt: null,
      createdAt: now,
    });

    const warnings: string[] = [];
    if (requiresExtra) {
      warnings.push(
        `High-value order: total ₹${paiseToInr(state.pricingPaise.grandTotalPaise)} exceeds ₹2,000. Explicit second confirmation (confirm_high_value: true) is required to place this order.`
      );
    }

    return {
      confirmation_id: confirmationId,
      expires_at: expiresAt.toISOString(),
      cart_hash: cartHash,
      restaurant_id: rest.id,
      restaurant_name: rest.name,
      delivery_address: resolvedAddress,
      items: state.items.map(stripInternalCartItem),
      pricing: toPricingBreakdownInr(state.pricingPaise),
      budget_inr:
        authUser.defaultBudgetPaise === null ? null : paiseToInr(authUser.defaultBudgetPaise),
      within_budget: true,
      requires_extra_reconfirmation: requiresExtra,
      eta_minutes: state.etaMinutes,
      warnings,
    };
  });
}

/** The saved preview the user is confirming. */
interface ConfirmationRow {
  id: string;
  user_id: string;
  restaurant_id: string;
  cart_version: number;
  cart_hash: string;
  cart_snapshot: SnapshotOrderItem[];
  delivery_address: string;
  item_total_paise: number;
  delivery_fee_paise: number;
  taxes_paise: number;
  grand_total_paise: number;
  eta_minutes: number;
  requires_extra_reconfirmation: boolean;
  expires_at: Date;
  used: boolean;
  invalidated_at: Date | null;
  created_at: Date;
}

/**
 * Turn a confirmed preview into an order.
 * All steps share one transaction with the cart locked, so an order is placed fully or not at all.
 */
export async function placeOrder(
  authUser: AuthUser,
  input: PlaceOrderInput
): Promise<PlaceOrderData> {
  const confirmationId = input.confirmation_id?.trim() ?? "";
  if (!confirmationId) {
    throw new DomainError(
      "CONFIRMATION_REQUIRED",
      "confirmation_id is required. Call preview_order first and obtain explicit user confirmation."
    );
  }

  return withUserCartTx(authUser.id, async (tx, lockedCart, client) => {
    const conf = await lockConfirmation(client, authUser.id, confirmationId);
    const state = await loadCartState(tx, authUser, lockedCart.version, lockedCart.restaurant_id);
    const restaurant = checkCartUnchanged(authUser, conf, state, lockedCart.version);
    assertCartItemsValid(authUser, state);
    checkBudgetAndHighValue(authUser, conf, input.confirm_high_value === true);

    await markConfirmationUsed(client, authUser.id, confirmationId);
    const placedAt = new Date();
    const orderId = await saveOrder(tx, authUser.id, conf, restaurant, placedAt);
    await clearCart(tx, authUser.id, lockedCart.version, placedAt);

    return {
      order_id: orderId,
      status: "PLACED",
      restaurant_id: restaurant.id,
      restaurant_name: restaurant.name,
      delivery_address: conf.delivery_address,
      items: conf.cart_snapshot.map((i) => ({
        dish_id: i.dish_id,
        name: i.name,
        unit_price_inr: i.unit_price_inr,
        quantity: i.quantity,
        line_total_inr: i.line_total_inr,
        veg_type: i.veg_type,
        jain_friendly: i.jain_friendly,
        spice_level: i.spice_level,
        allergens: i.allergens,
        notes: i.notes,
      })),
      pricing: toPricingBreakdownInr({
        itemTotalPaise: conf.item_total_paise,
        deliveryFeePaise: conf.delivery_fee_paise,
        taxesPaise: conf.taxes_paise,
        discountPaise: 0,
        grandTotalPaise: conf.grand_total_paise,
      }),
      eta_minutes: conf.eta_minutes,
      placed_at: placedAt.toISOString(),
    };
  });
}

/** Find this user's confirmation and lock it. It must be unused and not expired. */
async function lockConfirmation(
  client: PoolClient,
  userId: string,
  confirmationId: string
): Promise<ConfirmationRow> {
  // The cart is always locked before the confirmation, so two requests cannot deadlock.
  const lockRes = await client.query<ConfirmationRow>(
    `SELECT id, user_id, restaurant_id, cart_version, cart_hash, cart_snapshot,
            delivery_address, item_total_paise, delivery_fee_paise, taxes_paise,
            grand_total_paise, eta_minutes, requires_extra_reconfirmation,
            expires_at, used, invalidated_at, created_at
     FROM order_confirmations
     WHERE id = $1 AND user_id = $2
     FOR UPDATE`,
    [confirmationId, userId]
  );

  const conf = lockRes.rows[0];
  if (!conf) {
    throw new DomainError(
      "INVALID_CONFIRMATION_ID",
      "Confirmation ID was not found for this user."
    );
  }

  if (conf.used) {
    throw new DomainError(
      "CONFIRMATION_ALREADY_USED",
      "This confirmation ID has already been used to place an order."
    );
  }
  if (new Date(conf.expires_at).getTime() <= Date.now()) {
    throw new DomainError(
      "CONFIRMATION_EXPIRED",
      "This confirmation ID has expired. Call preview_order to generate a fresh confirmation ID."
    );
  }
  return conf;
}

/** The cart must be exactly what the user saw in the preview: same dishes, address and total. */
function checkCartUnchanged(
  authUser: AuthUser,
  conf: ConfirmationRow,
  state: ComputedCartState,
  cartVersion: number
) {
  if (!state.restaurant || state.items.length === 0) {
    throw new DomainError(
      "CONFIRMATION_MISMATCH",
      "Your cart no longer matches this confirmation snapshot. Call preview_order again."
    );
  }

  const liveHash = computeCartHash({
    userId: authUser.id,
    city: authUser.city,
    restaurantId: state.restaurant.id,
    deliveryAddress: conf.delivery_address,
    grandTotalPaise: state.pricingPaise.grandTotalPaise,
    items: state.items.map((i) => ({
      dish_id: i.dish_id,
      quantity: i.quantity,
      unit_price_paise: i.unit_price_paise,
    })),
  });

  if (
    conf.invalidated_at !== null ||
    conf.cart_version !== cartVersion ||
    conf.cart_hash !== liveHash ||
    conf.grand_total_paise !== state.pricingPaise.grandTotalPaise
  ) {
    throw new DomainError(
      "CONFIRMATION_MISMATCH",
      "Cart contents or totals have changed since preview_order. Call preview_order again."
    );
  }
  return state.restaurant;
}

/** Stay inside the profile budget, and ask twice above ₹2,000. */
function checkBudgetAndHighValue(
  authUser: AuthUser,
  conf: ConfirmationRow,
  confirmedHighValue: boolean
): void {
  if (
    authUser.defaultBudgetPaise !== null &&
    conf.grand_total_paise > authUser.defaultBudgetPaise
  ) {
    throw new DomainError(
      "BUDGET_EXCEEDED",
      `Order total ₹${paiseToInr(conf.grand_total_paise)} exceeds your budget of ₹${paiseToInr(authUser.defaultBudgetPaise)}.`,
      {
        details: {
          grand_total_inr: paiseToInr(conf.grand_total_paise),
          budget_inr: paiseToInr(authUser.defaultBudgetPaise),
        },
      }
    );
  }
  if (
    conf.grand_total_paise > HIGH_VALUE_ORDER_THRESHOLD_PAISE &&
    !confirmedHighValue
  ) {
    throw new DomainError(
      "RECONFIRMATION_REQUIRED",
      `Order total ₹${paiseToInr(conf.grand_total_paise)} exceeds ₹2,000. Explicit second confirmation (confirm_high_value: true) is required.`,
      {
        details: {
          grand_total_inr: paiseToInr(conf.grand_total_paise),
          threshold_inr: 2000,
        },
      }
    );
  }
}

/** Each confirmation works once. The "used = false" condition stops two orders from one preview. */
async function markConfirmationUsed(
  client: PoolClient,
  userId: string,
  confirmationId: string
): Promise<void> {
  const claimRes = await client.query<{ id: string }>(
    `UPDATE order_confirmations
     SET used = true
     WHERE id = $1 AND user_id = $2 AND used = false
     RETURNING id`,
    [confirmationId, userId]
  );
  if (claimRes.rowCount !== 1) {
    throw new DomainError(
      "CONFIRMATION_ALREADY_USED",
      "This confirmation ID has already been used to place an order."
    );
  }
}

/** Save the order with its simulated delivery times. */
async function saveOrder(
  tx: DbClient,
  userId: string,
  conf: ConfirmationRow,
  restaurant: { id: string; name: string },
  placedAt: Date
): Promise<string> {
  const after = (seconds: number) => new Date(placedAt.getTime() + seconds * 1000);
  const orderId = `ORD-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;

  await tx.insert(orders).values({
    id: orderId,
    userId,
    restaurantId: restaurant.id,
    restaurantName: restaurant.name,
    confirmationId: conf.id,
    status: "PLACED",
    itemsSnapshot: conf.cart_snapshot,
    deliveryAddress: conf.delivery_address,
    itemTotalPaise: conf.item_total_paise,
    deliveryFeePaise: conf.delivery_fee_paise,
    taxesPaise: conf.taxes_paise,
    grandTotalPaise: conf.grand_total_paise,
    baseEtaMinutes: conf.eta_minutes,
    placedAt,
    acceptedAt: after(ORDER_SIMULATOR_OFFSETS_SEC.ACCEPTED),
    preparingAt: after(ORDER_SIMULATOR_OFFSETS_SEC.PREPARING),
    outForDeliveryAt: after(ORDER_SIMULATOR_OFFSETS_SEC.OUT_FOR_DELIVERY),
    deliveredAt: after(ORDER_SIMULATOR_OFFSETS_SEC.DELIVERED),
    cancelledAt: null,
    cancelReason: null,
    refundAmountPaise: null,
  });
  return orderId;
}

async function clearCart(
  tx: DbClient,
  userId: string,
  cartVersion: number,
  now: Date
): Promise<void> {
  await tx.delete(cartItems).where(eq(cartItems.userId, userId));
  await tx
    .update(carts)
    .set({
      restaurantId: null,
      version: cartVersion + 1,
      updatedAt: now,
    })
    .where(eq(carts.userId, userId));
}
