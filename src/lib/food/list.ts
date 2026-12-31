import { and, eq } from "drizzle-orm";
import { getDb, withDbReadRetry } from "@/db";
import { dishes, restaurants } from "@/db/schema";
import type { AuthUser } from "@/lib/auth/session";
import { CITY_CENTROIDS } from "@/lib/constants";
import { getAllergenConflicts } from "@/lib/guardrails/allergens";
import { isDietAllowed } from "@/lib/guardrails/diet";
import { computeDistanceKm, computeSingleDishEta, computeTravelMinutes } from "@/lib/guardrails/eta";
import { computeSingleDishEstimatedTotalPaise, deliveryFeePaiseForDistance, paiseToInr } from "@/lib/guardrails/pricing";
import type { Food } from "./pick";

export type Eater = Pick<AuthUser, "city" | "lat" | "lng" | "diet" | "allergens">;

/** Someone who hasn't signed in: central Bengaluru, eats anything. */
export const GUEST: Eater = { city: "Bengaluru", ...CITY_CENTROIDS.Bengaluru, diet: "nonveg", allergens: [] };

export const baseName = (name: string) => name.replace(/ \((Combo|Large|Regular|Special)\)$/, "");

/** Every dish this person can order right now, best rated place first. */
export async function listFood(eater: Eater): Promise<Food[]> {
  const rows = await withDbReadRetry(() =>
    getDb()
      .select({ dish: dishes, place: restaurants })
      .from(dishes)
      .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
      .where(and(eq(restaurants.city, eater.city), eq(restaurants.isOpen, true), eq(dishes.isAvailable, true)))
  );

  // What each place cooks most, for "Also serves".
  const menus = new Map<string, Map<string, number>>();
  for (const { dish } of rows) {
    const menu = menus.get(dish.restaurantId) ?? new Map<string, number>();
    menu.set(baseName(dish.name), (menu.get(baseName(dish.name)) ?? 0) + 1);
    menus.set(dish.restaurantId, menu);
  }

  return rows
    .filter(({ dish }) => isDietAllowed(eater.diet, dish) && getAllergenConflicts(eater.allergens, dish).length === 0)
    .map(({ dish, place }) => {
      const km = computeDistanceKm(place.lat, place.lng, eater.lat, eater.lng);
      const base = baseName(dish.name);
      const also = [...menus.get(place.id)!].filter(([n]) => n !== base).sort((a, b) => b[1] - a[1]).slice(0, 2).map(([n]) => n);
      return {
        id: dish.id,
        restaurantId: place.id,
        name: dish.name,
        base,
        place: place.name,
        serves: place.cuisine,
        also,
        rating: Number(place.rating.toFixed(1)),
        km: Number(km.toFixed(1)),
        minutes: computeSingleDishEta(dish.prepMinutes, computeTravelMinutes(km)),
        price: paiseToInr(dish.pricePaise),
        toPay: paiseToInr(computeSingleDishEstimatedTotalPaise(dish.pricePaise, deliveryFeePaiseForDistance(km))),
        vegType: dish.vegType,
        jain: dish.jainFriendly,
        spice: dish.spiceLevel,
        allergens: dish.allergens,
      };
    })
    .sort((a, b) => b.rating - a.rating || Number(a.name !== a.base) - Number(b.name !== b.base) || a.id.localeCompare(b.id));
}
