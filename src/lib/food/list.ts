import { and, eq } from "drizzle-orm";
import { getDb, withDbReadRetry } from "@/db";
import { dishes, restaurants } from "@/db/schema";
import type { AuthUser } from "@/lib/auth/session";
import { CITY_CENTROIDS } from "@/lib/constants";
import { getAllergenConflicts } from "@/lib/guardrails/allergens";
import { isDietAllowed } from "@/lib/guardrails/diet";
import { computeDistanceKm, computeSingleDishEta, computeTravelMinutes } from "@/lib/guardrails/eta";
import { computeSingleDishEstimatedTotalPaise, deliveryFeePaiseForDistance, paiseToInr } from "@/lib/guardrails/pricing";
import { PHOTOS } from "./photos";
import { baseName, type Food } from "./pick";

export type Eater = Pick<AuthUser, "city" | "lat" | "lng" | "diet" | "allergens">;

/** Someone who hasn't signed in: central Bengaluru, eats anything. */
export const GUEST: Eater = { city: "Bengaluru", ...CITY_CENTROIDS.Bengaluru, diet: "nonveg", allergens: [] };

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
      const fee = deliveryFeePaiseForDistance(km);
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
        delivery: paiseToInr(fee),
        toPay: paiseToInr(computeSingleDishEstimatedTotalPaise(dish.pricePaise, fee)),
        vegType: dish.vegType,
        jain: dish.jainFriendly,
        spice: dish.spiceLevel,
        allergens: dish.allergens,
      };
    })
    .sort((a, b) => b.rating - a.rating || Number(a.name !== a.base) - Number(b.name !== b.base) || a.id.localeCompare(b.id));
}

export interface Fits { city: string; count: number; photos: string[] }

/** How many dishes someone can order, and four of them to show. */
export async function whatFits(eater: Eater): Promise<Fits> {
  const foods = await listFood(eater);
  const names = new Set(foods.map((f) => f.base));
  return { city: eater.city, count: foods.length, photos: Object.keys(PHOTOS).filter((n) => names.has(n)).slice(0, 4) };
}

/** Why a dish isn't in someone's list, and whether changing their profile would help. */
export async function whyNot(eater: Eater, id: string): Promise<{ why: string; fixable: boolean }> {
  const [row] = await withDbReadRetry(() =>
    getDb().select({ dish: dishes, place: restaurants }).from(dishes)
      .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id)).where(eq(dishes.id, id)).limit(1)
  );
  if (!row) return { why: "We can't find this dish. The link may be wrong.", fixable: false };
  const { dish, place } = row;
  const allergies = getAllergenConflicts(eater.allergens, dish).map((a) => a.replaceAll("_", " "));
  if (place.city !== eater.city) return { why: `${dish.name} from ${place.name} is in ${place.city}, and you're in ${eater.city}.`, fixable: true };
  if (allergies.length) return { why: `${dish.name} has ${allergies.join(" and ")}, and your profile says you're allergic.`, fixable: true };
  if (!isDietAllowed(eater.diet, dish)) {
    const diet = { jain: "Jain", veg: "veg", eggetarian: "veg or egg", nonveg: "" }[eater.diet];
    return { why: `${dish.name} isn't ${diet}, and your account is ${diet} only.`, fixable: true };
  }
  if (!place.isOpen) return { why: `${place.name} is closed right now.`, fixable: false };
  return { why: `${place.name} is out of ${dish.name} right now.`, fixable: false };
}
