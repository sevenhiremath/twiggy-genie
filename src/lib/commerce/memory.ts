import { and, desc, eq, ne } from "drizzle-orm";
import { getDb, withDbReadRetry } from "@/db";
import { orders } from "@/db/schema";

export interface FavoriteDish {
  restaurant_id: string;
  restaurant_name: string;
  dish_id: string;
  dish_name: string;
  order_count: number;
  total_quantity: number;
  last_ordered_at: string;
  spice_level: number;
  unit_price_inr: number;
}

export interface PreferenceMemory {
  total_non_cancelled_orders: number;
  average_spice_level: number | null;
  favorites: FavoriteDish[];
  usual: FavoriteDish | null;
  usual_prompt: string | null;
}

export async function getUserPreferenceMemory(
  userId: string,
  limit = 5
): Promise<PreferenceMemory> {
  const rows = await withDbReadRetry(() =>
    getDb()
      .select({
        id: orders.id,
        restaurantId: orders.restaurantId,
        restaurantName: orders.restaurantName,
        itemsSnapshot: orders.itemsSnapshot,
        placedAt: orders.placedAt,
      })
      .from(orders)
      .where(and(eq(orders.userId, userId), ne(orders.status, "CANCELLED")))
      .orderBy(desc(orders.placedAt))
      .limit(100)
  );

  if (rows.length === 0) {
    return {
      total_non_cancelled_orders: 0,
      average_spice_level: null,
      favorites: [],
      usual: null,
      usual_prompt: null,
    };
  }

  let weightedSpiceSum = 0;
  let totalItemUnits = 0;

  const agg = new Map<
    string,
    {
      restaurant_id: string;
      restaurant_name: string;
      dish_id: string;
      dish_name: string;
      order_count: number;
      total_quantity: number;
      last_ordered_at: Date;
      spice_level: number;
      unit_price_inr: number;
    }
  >();

  for (const row of rows) {
    const seenKeysInOrder = new Set<string>();
    for (const item of row.itemsSnapshot) {
      const qty = Math.max(1, item.quantity);
      weightedSpiceSum += item.spice_level * qty;
      totalItemUnits += qty;

      const key = `${row.restaurantId}::${item.dish_id}`;
      const existing = agg.get(key);
      if (existing) {
        existing.total_quantity += qty;
        if (!seenKeysInOrder.has(key)) {
          existing.order_count += 1;
          seenKeysInOrder.add(key);
        }
        if (row.placedAt.getTime() > existing.last_ordered_at.getTime()) {
          existing.last_ordered_at = row.placedAt;
          existing.restaurant_name = row.restaurantName;
          existing.dish_name = item.name;
          existing.spice_level = item.spice_level;
          existing.unit_price_inr = item.unit_price_inr;
        }
      } else {
        seenKeysInOrder.add(key);
        agg.set(key, {
          restaurant_id: row.restaurantId,
          restaurant_name: row.restaurantName,
          dish_id: item.dish_id,
          dish_name: item.name,
          order_count: 1,
          total_quantity: qty,
          last_ordered_at: row.placedAt,
          spice_level: item.spice_level,
          unit_price_inr: item.unit_price_inr,
        });
      }
    }
  }

  const favorites: FavoriteDish[] = [...agg.values()]
    .sort((a, b) => {
      if (b.order_count !== a.order_count) return b.order_count - a.order_count;
      if (b.total_quantity !== a.total_quantity) return b.total_quantity - a.total_quantity;
      return b.last_ordered_at.getTime() - a.last_ordered_at.getTime();
    })
    .slice(0, limit)
    .map((entry) => ({
      restaurant_id: entry.restaurant_id,
      restaurant_name: entry.restaurant_name,
      dish_id: entry.dish_id,
      dish_name: entry.dish_name,
      order_count: entry.order_count,
      total_quantity: entry.total_quantity,
      last_ordered_at: entry.last_ordered_at.toISOString(),
      spice_level: entry.spice_level,
      unit_price_inr: entry.unit_price_inr,
    }));

  const usual = favorites[0] ?? null;
  const averageSpiceLevel =
    totalItemUnits > 0 ? Number((weightedSpiceSum / totalItemUnits).toFixed(2)) : null;

  return {
    total_non_cancelled_orders: rows.length,
    average_spice_level: averageSpiceLevel,
    favorites,
    usual,
    usual_prompt: usual ? `Order your usual from ${usual.restaurant_name}?` : null,
  };
}
