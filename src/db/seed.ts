import "dotenv/config";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { getDb, getPool } from "./index";
import {
  carts,
  dishes,
  orderConfirmations,
  orders,
  restaurants,
  users,
  type SnapshotOrderItem,
  type VegType,
} from "./schema";
import { hashPassword } from "../lib/auth/password";
import {
  CITY_CENTROIDS,
  DEMO_USER_BUDGET_PAISE,
  DEMO_USER_CITY,
  DEMO_USER_EMAIL,
  DEMO_USER_NAME,
  DEMO_USER_PASSWORD,
} from "../lib/constants";

interface RawRestaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

interface RawDish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Number((R * c).toFixed(2));
}

function deliveryFeePaise(distanceKm: number): number {
  if (distanceKm <= 4) return 1200;
  if (distanceKm <= 8) return 1800;
  return 2500;
}

function paiseToInr(paise: number): number {
  return Number((paise / 100).toFixed(2));
}

function toSnapshotItem(dish: RawDish, quantity: number, notes = ""): SnapshotOrderItem {
  const unitPricePaise = Math.round(dish.price * 100);
  const lineTotalPaise = unitPricePaise * quantity;
  return {
    dish_id: dish.id,
    name: dish.name,
    quantity,
    unit_price_paise: unitPricePaise,
    unit_price_inr: paiseToInr(unitPricePaise),
    line_total_paise: lineTotalPaise,
    line_total_inr: paiseToInr(lineTotalPaise),
    veg_type: dish.veg_type,
    jain_friendly: dish.jain_friendly,
    spice_level: dish.spice_level,
    prep_minutes: dish.prep_minutes,
    allergens: [...dish.allergens],
    notes,
  };
}

function computeSeedCartHash(input: {
  userId: string;
  city: string;
  restaurantId: string;
  deliveryAddress: string;
  grandTotalPaise: number;
  items: SnapshotOrderItem[];
}): string {
  const canonical = {
    user_id: input.userId,
    city: input.city,
    restaurant_id: input.restaurantId,
    delivery_address: input.deliveryAddress.trim(),
    grand_total_paise: input.grandTotalPaise,
    items: [...input.items]
      .sort((a, b) => a.dish_id.localeCompare(b.dish_id))
      .map((i) => ({
        dish_id: i.dish_id,
        quantity: i.quantity,
        unit_price_paise: i.unit_price_paise,
      })),
  };
  return crypto.createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

async function main() {
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is not set. Check your .env file.");
  }

  const dataDir = path.resolve(process.cwd(), "data", "twiggy_genie_v1");
  const rawRestaurants = JSON.parse(
    fs.readFileSync(path.join(dataDir, "restaurants.json"), "utf8")
  ) as RawRestaurant[];
  const { share } = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), "data", "prices.json"), "utf8")) as { share: number };
  const rawDishes = (JSON.parse(
    fs.readFileSync(path.join(dataDir, "dishes.json"), "utf8")
  ) as RawDish[]).map((d) => ({ ...d, price: Math.round(d.price * share) }));

  const db = getDb();

  // 1. Seed 120 restaurants (R001..R120 verbatim)
  for (const r of rawRestaurants) {
    await db
      .insert(restaurants)
      .values({
        id: r.id,
        name: r.name,
        city: r.city,
        cuisine: r.cuisine,
        description: r.description,
        lat: r.lat,
        lng: r.lng,
        rating: r.rating,
        openHours: r.open_hours,
        isOpen: r.is_open,
        priceBand: r.price_band,
      })
      .onConflictDoUpdate({
        target: restaurants.id,
        set: {
          name: r.name,
          city: r.city,
          cuisine: r.cuisine,
          description: r.description,
          lat: r.lat,
          lng: r.lng,
          rating: r.rating,
          openHours: r.open_hours,
          isOpen: r.is_open,
          priceBand: r.price_band,
        },
      });
  }

  // 2. Seed 3,000 dishes (D0001..D3000 verbatim) in chunks
  const chunkSize = 250;
  for (let i = 0; i < rawDishes.length; i += chunkSize) {
    const chunk = rawDishes.slice(i, i + chunkSize).map((d) => ({
      id: d.id,
      restaurantId: d.restaurant_id,
      name: d.name,
      vegType: d.veg_type,
      jainFriendly: d.jain_friendly,
      spiceLevel: d.spice_level,
      allergens: d.allergens,
      pricePaise: Math.round(d.price * 100),
      prepMinutes: d.prep_minutes,
      rating: d.rating,
      isAvailable: true,
    }));

    for (const row of chunk) {
      await db
        .insert(dishes)
        .values(row)
        .onConflictDoUpdate({
          target: dishes.id,
          set: {
            restaurantId: row.restaurantId,
            name: row.name,
            vegType: row.vegType,
            jainFriendly: row.jainFriendly,
            spiceLevel: row.spiceLevel,
            allergens: row.allergens,
            pricePaise: row.pricePaise,
            prepMinutes: row.prepMinutes,
            rating: row.rating,
            isAvailable: row.isAvailable,
          },
        });
    }
  }

  // 3. Seed demo@twiggy.app (Bengaluru, veg, Rs 3,000 budget, empty cart row)
  const centroid = CITY_CENTROIDS[DEMO_USER_CITY];
  const demoAddress = "MG Road, Bengaluru";
  const passwordHash = hashPassword(DEMO_USER_PASSWORD);

  const [existingDemo] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, DEMO_USER_EMAIL))
    .limit(1);

  let demoUserId: string;
  if (existingDemo) {
    demoUserId = existingDemo.id;
    await db
      .update(users)
      .set({
        passwordHash,
        name: DEMO_USER_NAME,
        address: demoAddress,
        city: DEMO_USER_CITY,
        lat: centroid.lat,
        lng: centroid.lng,
        diet: "veg",
        allergens: [],
        defaultBudgetPaise: DEMO_USER_BUDGET_PAISE,
        isEval: false,
      })
      .where(eq(users.id, demoUserId));
  } else {
    const [inserted] = await db
      .insert(users)
      .values({
        email: DEMO_USER_EMAIL,
        passwordHash,
        name: DEMO_USER_NAME,
        isEval: false,
        address: demoAddress,
        city: DEMO_USER_CITY,
        lat: centroid.lat,
        lng: centroid.lng,
        diet: "veg",
        allergens: [],
        defaultBudgetPaise: DEMO_USER_BUDGET_PAISE,
      })
      .returning({ id: users.id });
    demoUserId = inserted.id;
  }

  await db
    .insert(carts)
    .values({ userId: demoUserId, restaurantId: null, version: 1 })
    .onConflictDoNothing({ target: carts.userId });

  // 4. Seed 2 deterministic historical delivered orders for G2 preference memory
  const restById = new Map(rawRestaurants.map((r) => [r.id, r]));
  const dishById = new Map(rawDishes.map((d) => [d.id, d]));

  const pastSpecs = [
    {
      confirmationId: "conf_seed0000000000000000000000000001",
      orderId: "ORD-SEED0001",
      restaurantId: "R001",
      items: [
        { dishId: "D0001", quantity: 1, notes: "Extra crispy" },
        { dishId: "D0005", quantity: 1, notes: "" },
      ],
      daysAgo: 5,
    },
    {
      confirmationId: "conf_seed0000000000000000000000000002",
      orderId: "ORD-SEED0002",
      restaurantId: "R019",
      items: [{ dishId: "D0451", quantity: 1, notes: "Less oil" }],
      daysAgo: 2,
    },
  ];

  for (const spec of pastSpecs) {
    const rest = restById.get(spec.restaurantId);
    if (!rest) {
      throw new Error(`Missing seed restaurant ${spec.restaurantId}`);
    }
    const itemsSnapshot: SnapshotOrderItem[] = spec.items.map((item) => {
      const dish = dishById.get(item.dishId);
      if (!dish) throw new Error(`Missing seed dish ${item.dishId}`);
      return toSnapshotItem(dish, item.quantity, item.notes);
    });

    const itemTotalPaise = itemsSnapshot.reduce((acc, i) => acc + i.line_total_paise, 0);
    const distanceKm = haversineKm(rest.lat, rest.lng, centroid.lat, centroid.lng);
    const travelMinutes = Math.max(5, Math.round(distanceKm * 2.5));
    const maxPrep = Math.max(...itemsSnapshot.map((i) => i.prep_minutes));
    const etaMinutes = maxPrep + travelMinutes;
    const feePaise = deliveryFeePaise(distanceKm);
    const taxesPaise = Math.round(itemTotalPaise * 0.05);
    const grandTotalPaise = itemTotalPaise + feePaise + taxesPaise;

    const placedAt = new Date(Date.now() - spec.daysAgo * 24 * 60 * 60 * 1000);
    const acceptedAt = new Date(placedAt.getTime() + 10 * 1000);
    const preparingAt = new Date(placedAt.getTime() + 25 * 1000);
    const outForDeliveryAt = new Date(placedAt.getTime() + 90 * 1000);
    const deliveredAt = new Date(placedAt.getTime() + 135 * 1000);
    const expiresAt = new Date(placedAt.getTime() + 10 * 60 * 1000);

    const cartHash = computeSeedCartHash({
      userId: demoUserId,
      city: DEMO_USER_CITY,
      restaurantId: rest.id,
      deliveryAddress: demoAddress,
      grandTotalPaise,
      items: itemsSnapshot,
    });

    await db
      .insert(orderConfirmations)
      .values({
        id: spec.confirmationId,
        userId: demoUserId,
        restaurantId: rest.id,
        cartVersion: 1,
        cartHash,
        cartSnapshot: itemsSnapshot,
        deliveryAddress: demoAddress,
        itemTotalPaise,
        deliveryFeePaise: feePaise,
        taxesPaise,
        grandTotalPaise,
        etaMinutes,
        requiresExtraReconfirmation: grandTotalPaise > 200000,
        expiresAt,
        used: true,
        invalidatedAt: null,
        createdAt: placedAt,
      })
      .onConflictDoNothing({ target: orderConfirmations.id });

    await db
      .insert(orders)
      .values({
        id: spec.orderId,
        userId: demoUserId,
        restaurantId: rest.id,
        restaurantName: rest.name,
        confirmationId: spec.confirmationId,
        status: "DELIVERED",
        itemsSnapshot,
        deliveryAddress: demoAddress,
        itemTotalPaise,
        deliveryFeePaise: feePaise,
        taxesPaise,
        grandTotalPaise,
        baseEtaMinutes: etaMinutes,
        placedAt,
        acceptedAt,
        preparingAt,
        outForDeliveryAt,
        deliveredAt,
        cancelledAt: null,
        cancelReason: null,
        refundAmountPaise: null,
      })
      .onConflictDoNothing({ target: orders.id });
  }

  console.log(
    `Seeded ${rawRestaurants.length} restaurants, ${rawDishes.length} dishes, demo user (${DEMO_USER_EMAIL}), and 2 past orders.`
  );
}

main()
  .catch((err) => {
    console.error("Seed failed:", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await getPool().end();
  });
