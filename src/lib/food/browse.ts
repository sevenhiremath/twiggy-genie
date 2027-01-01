import { PHOTOS } from "./photos";
import { search, typeOf, type Food, type FoodType } from "./pick";

/** What the landing page asks first. The dish is the photo we'd like to show for it. */
export const KINDS: { type: FoodType; title: string; dish: string }[] = [
  { type: "meal", title: "Meals", dish: "Butter Chicken" },
  { type: "snack", title: "Snacks", dish: "Vada Pav" },
  { type: "sweet", title: "Something sweet", dish: "Gulab Jamun" },
];

/** A photo of something this person can order, so a veg eater never sees chicken here. */
export function kindPhoto(foods: Food[], type: FoodType): string | undefined {
  const names = foods.filter((f) => typeOf(f) === type && PHOTOS[f.base]).map((f) => f.base);
  const best = KINDS.find((k) => k.type === type)!.dish;
  return PHOTOS[names.includes(best) ? best : names[0]]?.img;
}

export interface Filters { q: string; kind?: FoodType; price: string; min: string; stars: string; veg: boolean; sort: string }

/** The dishes to list. A search looks through every kind. */
export function browse(foods: Food[], f: Filters): { all: Food[]; onlyPlaces: boolean } {
  const searching = f.q.trim() !== "";
  const [lo, hi] = (f.price || "0-99999").split("-").map(Number);
  const byDish = searching ? search(foods, f.q) : foods.filter((d) => typeOf(d) === f.kind);
  let all = (searching && !byDish.length ? search(foods, f.q, "place") : byDish).filter((d) =>
    d.price >= lo && d.price < hi && (!f.min || d.minutes <= +f.min) && (!f.stars || d.rating >= +f.stars) &&
      (!f.veg || d.vegType === "veg")
  );
  // The list comes in best rated first.
  const by = { min: "minutes", price: "price", km: "km" }[f.sort] as "minutes" | "price" | "km" | undefined;
  if (by) all.sort((a, b) => a[by] - b[by]);
  if (!searching) {
    // Browsing shows each dish once, from the first place that fits. Searching shows every place.
    const once = new Map<string, Food>();
    for (const d of all) if (!once.has(d.base)) once.set(d.base, d);
    all = [...once.values()];
  }
  return { all, onlyPlaces: searching && !byDish.length };
}
