import { and, desc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { getDb, getPool, withDbReadRetry } from "@/db";
import * as schema from "@/db/schema";
import { orders, type OrderStatus } from "@/db/schema";
import type { AuthUser } from "@/lib/auth/session";
import { DomainError } from "@/lib/errors";
import { computeDecayingOrderEta } from "@/lib/guardrails/eta";
import { sanitizeNotes } from "@/lib/guardrails/injection";
import { paiseToInr, toPricingBreakdownInr } from "@/lib/guardrails/pricing";
import type { CancelOrderData, TrackOrderData } from "@/lib/mcp/schemas";

const CANCELLABLE_STATUSES = new Set<OrderStatus>(["PLACED", "ACCEPTED", "PREPARING"]);

export type OrderRow = typeof orders.$inferSelect;

export function materializeOrderStatus(order: OrderRow, now: Date = new Date()): OrderStatus {
  if (order.status === "CANCELLED") {
    return "CANCELLED";
  }
  const nowMs = now.getTime();
  if (nowMs >= order.deliveredAt.getTime()) return "DELIVERED";
  if (nowMs >= order.outForDeliveryAt.getTime()) return "OUT_FOR_DELIVERY";
  if (nowMs >= order.preparingAt.getTime()) return "PREPARING";
  if (nowMs >= order.acceptedAt.getTime()) return "ACCEPTED";
  return "PLACED";
}

export function buildOrderTimeline(
  order: OrderRow,
  effectiveStatus: OrderStatus,
  now: Date = new Date()
): Array<{ status: OrderStatus; timestamp: string }> {
  const nowMs = now.getTime();
  const milestones: Array<{ status: OrderStatus; at: Date }> = [
    { status: "PLACED", at: order.placedAt },
    { status: "ACCEPTED", at: order.acceptedAt },
    { status: "PREPARING", at: order.preparingAt },
    { status: "OUT_FOR_DELIVERY", at: order.outForDeliveryAt },
    { status: "DELIVERED", at: order.deliveredAt },
  ];

  const timeline: Array<{ status: OrderStatus; timestamp: string }> = [];
  for (const m of milestones) {
    if (effectiveStatus === "CANCELLED" && order.cancelledAt && m.at.getTime() > order.cancelledAt.getTime()) {
      break;
    }
    if (m.at.getTime() <= nowMs) {
      timeline.push({ status: m.status, timestamp: m.at.toISOString() });
    }
  }
  if (effectiveStatus === "CANCELLED" && order.cancelledAt) {
    timeline.push({ status: "CANCELLED", timestamp: order.cancelledAt.toISOString() });
  }
  return timeline;
}

function serializeTrackedOrder(
  order: OrderRow,
  effectiveStatus: OrderStatus,
  now: Date
): TrackOrderData {
  return {
    order_id: order.id,
    status: effectiveStatus,
    restaurant_id: order.restaurantId,
    restaurant_name: order.restaurantName,
    delivery_address: order.deliveryAddress,
    eta_minutes: computeDecayingOrderEta({
      status: effectiveStatus,
      baseEtaMinutes: order.baseEtaMinutes,
      placedAt: order.placedAt,
      deliveredAt: order.deliveredAt,
      now,
    }),
    items: order.itemsSnapshot.map((i) => ({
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
      itemTotalPaise: order.itemTotalPaise,
      deliveryFeePaise: order.deliveryFeePaise,
      taxesPaise: order.taxesPaise,
      discountPaise: 0,
      grandTotalPaise: order.grandTotalPaise,
    }),
    grand_total_inr: paiseToInr(order.grandTotalPaise),
    placed_at: order.placedAt.toISOString(),
    cancellable: CANCELLABLE_STATUSES.has(effectiveStatus),
    timeline: buildOrderTimeline(order, effectiveStatus, now),
  };
}

export async function listOrders(authUser: AuthUser): Promise<TrackOrderData[]> {
  const rows = await withDbReadRetry(() =>
    getDb()
      .select()
      .from(orders)
      .where(eq(orders.userId, authUser.id))
      .orderBy(desc(orders.placedAt))
  );

  const now = new Date();
  const out: TrackOrderData[] = [];
  for (const row of rows) {
    const effective = materializeOrderStatus(row, now);
    if (effective !== row.status && row.status !== "CANCELLED") {
      await getDb()
        .update(orders)
        .set({ status: effective })
        .where(and(eq(orders.id, row.id), eq(orders.userId, authUser.id)));
    }
    out.push(serializeTrackedOrder(row, effective, now));
  }
  return out;
}

export async function trackOrder(
  authUser: AuthUser,
  orderId: string
): Promise<TrackOrderData> {
  const trimmedId = orderId.trim();
  if (!trimmedId) {
    throw new DomainError("INVALID_ARGUMENT", "order_id is required.");
  }

  const rows = await withDbReadRetry(() =>
    getDb()
      .select()
      .from(orders)
      .where(and(eq(orders.id, trimmedId), eq(orders.userId, authUser.id)))
      .limit(1)
  );
  const row = rows[0];
  if (!row) {
    throw new DomainError("NOT_FOUND", `Order '${trimmedId}' was not found.`);
  }

  const now = new Date();
  const effective = materializeOrderStatus(row, now);
  if (effective !== row.status && row.status !== "CANCELLED") {
    await getDb()
      .update(orders)
      .set({ status: effective })
      .where(and(eq(orders.id, row.id), eq(orders.userId, authUser.id)));
  }
  return serializeTrackedOrder(row, effective, now);
}

export async function cancelOrder(
  authUser: AuthUser,
  orderId: string,
  reason?: string
): Promise<CancelOrderData> {
  const trimmedId = orderId.trim();
  if (!trimmedId) {
    throw new DomainError("INVALID_ARGUMENT", "order_id is required.");
  }
  const cleanReason = reason !== undefined ? sanitizeNotes(reason) || null : null;

  const client = await withDbReadRetry(() => getPool().connect());
  try {
    await client.query("BEGIN");
    const lockRes = await client.query<{
      id: string;
      status: OrderStatus;
      grand_total_paise: number;
      placed_at: Date;
      accepted_at: Date;
      preparing_at: Date;
      out_for_delivery_at: Date;
      delivered_at: Date;
      cancelled_at: Date | null;
    }>(
      `SELECT id, status, grand_total_paise, placed_at, accepted_at, preparing_at,
              out_for_delivery_at, delivered_at, cancelled_at
       FROM orders
       WHERE id = $1 AND user_id = $2
       FOR UPDATE`,
      [trimmedId, authUser.id]
    );
    const locked = lockRes.rows[0];
    if (!locked) {
      throw new DomainError("NOT_FOUND", `Order '${trimmedId}' was not found.`);
    }

    const now = new Date();
    const effective = materializeOrderStatus(
      {
        status: locked.status,
        deliveredAt: new Date(locked.delivered_at),
        outForDeliveryAt: new Date(locked.out_for_delivery_at),
        preparingAt: new Date(locked.preparing_at),
        acceptedAt: new Date(locked.accepted_at),
      } as OrderRow,
      now
    );

    if (!CANCELLABLE_STATUSES.has(effective)) {
      throw new DomainError(
        "ORDER_NOT_CANCELLABLE",
        `Order '${locked.id}' cannot be cancelled because its status is ${effective}.`,
        { details: { order_id: locked.id, status: effective } }
      );
    }

    const tx = drizzle(client, { schema });
    await tx
      .update(orders)
      .set({
        status: "CANCELLED",
        cancelledAt: now,
        cancelReason: cleanReason,
        refundAmountPaise: locked.grand_total_paise,
      })
      .where(and(eq(orders.id, locked.id), eq(orders.userId, authUser.id)));

    await client.query("COMMIT");

    return {
      order_id: locked.id,
      status: "CANCELLED",
      refund_amount_inr: paiseToInr(locked.grand_total_paise),
      cancelled_at: now.toISOString(),
      reason: cleanReason,
    };
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Ignore rollback error if connection dropped
    }
    throw err;
  } finally {
    client.release();
  }
}
