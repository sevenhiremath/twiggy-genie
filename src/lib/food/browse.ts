import { PHOTOS } from "./photos";
import { search, typeOf, type Food } from "./pick";

export interface Kind { id: string; title: string; fits: (f: Food) => boolean; photos?: string[]; sort?: string }

/** What the landing page asks first. The ones with photos are big, and the rest are buttons under them. */
export const KINDS: Kind[] = [
  { id: "meal", title: "Meals", fits: (f) => typeOf(f) === "meal", photos: ["Butter Chicken", "Dal Makhani", "Chole Bhature"] },
  { id: "snack", title: "Snacks", fits: (f) => typeOf(f) === "snack", photos: ["Vada Pav", "Pani Puri", "Bhel Puri"] },
  { id: "south", title: "South Indian", fits: (f) => f.serves === "South Indian", photos: ["Masala Dosa", "Idli Sambar", "Rava Upma"] },
  { id: "sweet", title: "Something sweet", fits: (f) => typeOf(f) === "sweet", photos: ["Gulab Jamun", "Rasmalai"] },
  { id: "north", title: "North Indian", fits: (f) => f.serves === "North Indian" },
  { id: "chinese", title: "Chinese", fits: (f) => f.serves === "Chinese" },
  { id: "cheap", title: "Under ₹75", fits: (f) => f.price < 75 },
  { id: "quick", title: "Within 30 min", fits: (f) => f.minutes <= 30, sort: "min" },
  { id: "near", title: "Closest", fits: () => true, sort: "km" },
  { id: "all", title: "Everything", fits: () => true },
];

/** A photo of something this person can order, so a veg eater never sees chicken here. */
export function kindPhoto(foods: Food[], kind: Kind): string | undefined {
  const names = foods.filter((f) => kind.fits(f) && PHOTOS[f.base]).map((f) => f.base);
  return PHOTOS[kind.photos?.find((p) => names.includes(p)) ?? names[0]]?.img;
}

export interface Filters { q: string; kind?: Kind; price: string; min: string; stars: string; veg: boolean; sort: string }

/** The dishes to list. A search looks through every kind. */
export function browse(foods: Food[], f: Filters): { all: Food[]; onlyPlaces: boolean } {
  const searching = f.q.trim() !== "";
  const [lo, hi] = (f.price || "0-99999").split("-").map(Number);
  const byDish = searching ? search(foods, f.q) : foods.filter((d) => f.kind?.fits(d));
  let all = (searching && !byDish.length ? search(foods, f.q, "place") : byDish).filter((d) =>
    d.price >= lo && d.price < hi && (!f.min || d.minutes <= +f.min) && (!f.stars || d.rating >= +f.stars) &&
      (!f.veg || d.vegType === "veg")
  );
  // The list comes in best rated first.
  const by = { min: "minutes", price: "price", km: "km" }[f.sort || (!searching && f.kind?.sort) || ""] as "minutes" | "price" | "km" | undefined;
  if (by) all.sort((a, b) => a[by] - b[by]);
  if (!searching) {
    // Browsing shows each dish once, from the first place that fits. Searching shows every place.
    const once = new Map<string, Food>();
    for (const d of all) if (!once.has(d.base)) once.set(d.base, d);
    all = [...once.values()];
  }
  return { all, onlyPlaces: searching && !byDish.length };
}
