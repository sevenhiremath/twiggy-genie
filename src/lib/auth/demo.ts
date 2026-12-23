import crypto from "node:crypto";
import { inArray } from "drizzle-orm";
import { getDb, withDbReadRetry } from "@/db";
import {
  carts,
  dishes,
  orderConfirmations,
  orders,
  restaurants,
  users,
  type SnapshotOrderItem,
} from "@/db/schema";
import {
  CITY_CENTROIDS,
  DEMO_USER_BUDGET_PAISE,
  DEMO_USER_CITY,
  DEMO_USER_NAME,
  ORDER_SIMULATOR_OFFSETS_SEC,
} from "@/lib/constants";
import { computeDistanceKm, computeTravelMinutes } from "@/lib/guardrails/eta";
import { computeCartHash, computePricingPaise, paiseToInr } from "@/lib/guardrails/pricing";
import { purgeStaleEvalUsersNonFatal } from "./eval-token";

const DEMO_PAST_ORDER_SPECS = [
  {
    restaurantId: "R001",
    items: [
      { dishId: "D0001", quantity: 1, notes: "Extra crispy" },
      { dishId: "D0005", quantity: 1, notes: "" },
    ],
    daysAgo: 5,
  },
  {
    restaurantId: "R019",
    items: [{ dishId: "D0451", quantity: 1, notes: "Less oil" }],
    daysAgo: 2,
  },
] as const;

export async function createDemo() {
  const centroid = CITY_CENTROIDS[DEMO_USER_CITY];
  const demoAddress = "MG Road, Bengaluru";
  const email = `demo_${crypto.randomUUID()}@eval.twiggy.local`;

  const restIds = DEMO_PAST_ORDER_SPECS.map((s) => s.restaurantId);
  const dishIds = DEMO_PAST_ORDER_SPECS.flatMap((s) => s.items.map((i) => i.dishId));

  const [restRows, dishRows] = await withDbReadRetry(() =>
    Promise.all([
      getDb().select().from(restaurants).where(inArray(restaurants.id, restIds)),
      getDb().select().from(dishes).where(inArray(dishes.id, dishIds)),
    ])
  );
  const restById = new Map(restRows.map((r) => [r.id, r]));
  const dishById = new Map(dishRows.map((d) => [d.id, d]));

  const guest = await getDb().transaction(async (tx) => {
    const [user] = await tx
      .insert(users)
      .values({
        name: DEMO_USER_NAME,
        email,
        isEval: true,
        city: DEMO_USER_CITY,
        address: demoAddress,
        ...centroid,
        diet: "veg",
        allergens: [],
        defaultBudgetPaise: DEMO_USER_BUDGET_PAISE,
      })
      .returning();

    await tx.insert(carts).values({ userId: user.id });

    for (const spec of DEMO_PAST_ORDER_SPECS) {
      const rest = restById.get(spec.restaurantId);
      if (!rest) continue;

      const itemsSnapshot: SnapshotOrderItem[] = [];
      let allFound = true;
      for (const item of spec.items) {
        const dish = dishById.get(item.dishId);
        if (!dish) {
          allFound = false;
          break;
        }
        const lineTotalPaise = dish.pricePaise * item.quantity;
        itemsSnapshot.push({
          dish_id: dish.id,
          name: dish.name,
          quantity: item.quantity,
          unit_price_paise: dish.pricePaise,
          unit_price_inr: paiseToInr(dish.pricePaise),
          line_total_paise: lineTotalPaise,
          line_total_inr: paiseToInr(lineTotalPaise),
          veg_type: dish.vegType,
          jain_friendly: dish.jainFriendly,
          spice_level: dish.spiceLevel,
          prep_minutes: dish.prepMinutes,
          allergens: [...dish.allergens],
          notes: item.notes,
        });
      }
      if (!allFound || itemsSnapshot.length === 0) continue;

      const itemTotalPaise = itemsSnapshot.reduce((sum, i) => sum + i.line_total_paise, 0);
      const distanceKm = computeDistanceKm(rest.lat, rest.lng, centroid.lat, centroid.lng);
      const travelMinutes = computeTravelMinutes(distanceKm);
      const maxPrep = Math.max(...itemsSnapshot.map((i) => i.prep_minutes));
      const etaMinutes = maxPrep + travelMinutes;
      const pricing = computePricingPaise(itemTotalPaise, distanceKm);

      const placedAt = new Date(Date.now() - spec.daysAgo * 24 * 60 * 60 * 1000);
      const acceptedAt = new Date(placedAt.getTime() + ORDER_SIMULATOR_OFFSETS_SEC.ACCEPTED * 1000);
      const preparingAt = new Date(placedAt.getTime() + ORDER_SIMULATOR_OFFSETS_SEC.PREPARING * 1000);
      const outForDeliveryAt = new Date(
        placedAt.getTime() + ORDER_SIMULATOR_OFFSETS_SEC.OUT_FOR_DELIVERY * 1000
      );
      const deliveredAt = new Date(placedAt.getTime() + ORDER_SIMULATOR_OFFSETS_SEC.DELIVERED * 1000);
      const expiresAt = new Date(placedAt.getTime() + 10 * 60 * 1000);

      const confirmationId = `conf_${crypto.randomBytes(16).toString("hex")}`;
      const orderId = `ORD-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
      const cartHash = computeCartHash({
        userId: user.id,
        city: DEMO_USER_CITY,
        restaurantId: rest.id,
        deliveryAddress: demoAddress,
        grandTotalPaise: pricing.grandTotalPaise,
        items: itemsSnapshot.map((i) => ({
          dish_id: i.dish_id,
          quantity: i.quantity,
          unit_price_paise: i.unit_price_paise,
        })),
      });

      await tx.insert(orderConfirmations).values({
        id: confirmationId,
        userId: user.id,
        restaurantId: rest.id,
        cartVersion: 1,
        cartHash,
        cartSnapshot: itemsSnapshot,
        deliveryAddress: demoAddress,
        itemTotalPaise: pricing.itemTotalPaise,
        deliveryFeePaise: pricing.deliveryFeePaise,
        taxesPaise: pricing.taxesPaise,
        grandTotalPaise: pricing.grandTotalPaise,
        etaMinutes,
        requiresExtraReconfirmation: pricing.grandTotalPaise > 200_000,
        expiresAt,
        used: true,
        invalidatedAt: null,
        createdAt: placedAt,
      });

      await tx.insert(orders).values({
        id: orderId,
        userId: user.id,
        restaurantId: rest.id,
        restaurantName: rest.name,
        confirmationId,
        status: "DELIVERED",
        itemsSnapshot,
        deliveryAddress: demoAddress,
        itemTotalPaise: pricing.itemTotalPaise,
        deliveryFeePaise: pricing.deliveryFeePaise,
        taxesPaise: pricing.taxesPaise,
        grandTotalPaise: pricing.grandTotalPaise,
        baseEtaMinutes: etaMinutes,
        placedAt,
        acceptedAt,
        preparingAt,
        outForDeliveryAt,
        deliveredAt,
        cancelledAt: null,
        cancelReason: null,
        refundAmountPaise: null,
      });
    }

    return user;
  });

  await purgeStaleEvalUsersNonFatal();
  return guest;
}
