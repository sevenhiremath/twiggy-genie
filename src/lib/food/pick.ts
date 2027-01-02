import type { DietType, VegType } from "@/db/schema";
import { orderLimits, wantsSpicy } from "@/lib/agent/limits";
import { GST_RATE, normalizeAllergens } from "@/lib/constants";
import { getAllergenConflicts } from "@/lib/guardrails/allergens";
import { isDietAllowed, stricterDiet } from "@/lib/guardrails/diet";

/** One dish as the food pages show it. */
export interface Food {
  id: string;
  restaurantId: string;
  name: string;
  /** The name without a size, like "Masala Dosa" for "Masala Dosa (Large)". */
  base: string;
  place: string;
  serves: string;
  also: string[];
  rating: number;
  km: number;
  minutes: number;
  price: number;
  delivery: number;
  /** One of this dish with delivery and tax. */
  toPay: number;
  vegType: VegType;
  jain: boolean;
  spice: number;
  allergens: string[];
}

export const baseName = (name: string) => name.replace(/ \((Combo|Large|Regular|Special)\)$/, "");
export const KIND: Record<VegType, string> = { veg: "Veg", egg: "Has egg", nonveg: "Not veg" };
/** ₹230 or ₹259.50, never ₹259.5. */
export const rupees = (n: number) =>
  `₹${n.toLocaleString("en-IN", { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 })}`;

/** The bill for this much food from one place. Counted in paise, like the cart does. */
export function billFor(food: number, delivery: number) {
  const paise = Math.round(food * 100);
  const tax = Math.round(paise * GST_RATE);
  return { tax: tax / 100, total: (paise + tax + Math.round(delivery * 100)) / 100 };
}

/** The cheapest of each other dish at the same place. */
export function moreFrom(food: Food, foods: Food[]): Food[] {
  const cheapest = new Map<string, Food>();
  for (const f of foods) {
    if (f.restaurantId !== food.restaurantId || f.base === food.base) continue;
    const best = cheapest.get(f.base);
    if (!best || f.price < best.price) cheapest.set(f.base, f);
  }
  return [...cheapest.values()].sort((a, b) => a.price - b.price || a.id.localeCompare(b.id));
}

export type FoodType = "snack" | "meal" | "sweet";
export type Heat = "mild" | "medium" | "spicy";

export interface Wants {
  type?: FoodType;
  diet?: DietType;
  maxToPay?: number;
  maxMinutes?: number;
  heat?: Heat;
  allergens?: string[];
  /** A dish, ingredient or kind of food they named. */
  words?: string;
  surprise?: boolean;
}

export const typeOf = (f: Pick<Food, "serves" | "base">): FoodType =>
  f.serves === "Desserts" ? "sweet" : f.serves === "Street Food" || f.base === "Sprouts Chaat" ? "snack" : "meal";

export const heatOf = (spice: number): Heat => (spice <= 2 ? "mild" : spice === 3 ? "medium" : "spicy");

/** Looks for the words in dishes, or in restaurant names. Kept apart so "biryani" doesn't bring up Biryani Express's desserts. */
export function search(foods: Food[], words: string, where: "dish" | "place" = "dish"): Food[] {
  const list = words.toLowerCase().split(/\s+/).filter(Boolean);
  const inText = (text: string) => list.every((w) => text.includes(w) || (w.length > 3 && text.includes(w.replace(/s$/, ""))));
  return foods.filter((f) => inText((where === "place" ? f.place : `${f.name} ${f.serves}`).toLowerCase()));
}

/** Diet and allergies always hold. Price, time and spice can miss, and then we say so. */
export function choose(foods: Food[], wants: Wants, seen: string[] = [], hasPhoto: (base: string) => boolean = () => false): Food | null {
  const fits = (wants.words ? search(foods, wants.words) : foods).filter(
    (f) =>
      (!wants.diet || isDietAllowed(wants.diet, { vegType: f.vegType, jainFriendly: f.jain })) &&
      getAllergenConflicts(wants.allergens ?? [], f).length === 0 &&
      (!wants.type || typeOf(f) === wants.type)
  );
  // "Show me another" means another dish, unless they named the dish.
  const shown = new Set(foods.filter((f) => seen.includes(f.id)).map((f) => f.base));
  const fresh = fits.filter((f) => (wants.words ? !seen.includes(f.id) : !shown.has(f.base)));
  const pool = fresh.length ? fresh : fits;
  if (!pool.length) return null;

  const misses = (f: Food) =>
    Number(f.toPay > (wants.maxToPay ?? Infinity)) +
    Number(f.minutes > (wants.maxMinutes ?? Infinity)) +
    Number(!!wants.heat && heatOf(f.spice) !== wants.heat);
  const order = [...pool].sort(
    (a, b) =>
      misses(a) - misses(b) ||
      Number(hasPhoto(b.base)) - Number(hasPhoto(a.base)) ||
      (misses(a) ? a.toPay - b.toPay : 0) ||
      b.rating - a.rating ||
      a.toPay - b.toPay ||
      a.id.localeCompare(b.id)
  );
  if (!wants.surprise) return order[0];
  const good = order.filter((f) => f.rating >= 4 && hasPhoto(f.base) && misses(f) === misses(order[0]));
  return good.length ? good[Math.floor(Math.random() * good.length)] : order[0];
}

const join = (parts: string[]) =>
  (parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0]).replace(/(, | and )it's /g, "$1");

/** Why this dish, in plain words. Every line comes from the menu, never from the AI. */
export function why(f: Food, wants: Wants): string {
  const good: string[] = [];
  const bad: string[] = [];
  if (wants.type) good.push({ snack: "it's a snack", meal: "it's a proper meal", sweet: "it's sweet" }[wants.type]);
  if (wants.diet === "veg") good.push("it's veg");
  if (wants.diet === "jain") good.push("it's Jain friendly");
  if (wants.diet === "eggetarian") good.push("it has no meat");
  if (wants.heat) {
    if (heatOf(f.spice) === wants.heat) good.push(`it's ${wants.heat === "medium" ? "medium spicy" : wants.heat}`);
    else bad.push(`it's ${heatOf(f.spice)}, not ${wants.heat}`);
  }
  if (wants.maxToPay) {
    if (f.toPay <= wants.maxToPay) good.push(`it's under ₹${wants.maxToPay} with delivery and tax`);
    else bad.push(`it comes to ${rupees(f.toPay)} with delivery and tax`);
  }
  if (wants.maxMinutes) (f.minutes <= wants.maxMinutes ? good : bad).push(`it takes ${f.minutes} minutes`);
  for (const a of wants.allergens ?? []) good.push(`the menu lists no ${a.replace("_", " ")}`);
  const start = good.length
    ? `I picked this because ${join(good)}.`
    : wants.words
      ? `You asked for ${wants.words}.`
      : f.rating >= 4.5
        ? `${f.place} is rated ${f.rating.toFixed(1)}, one of the best near you.`
        : "Something different this time.";
  return bad.length ? `${start} Just so you know, ${join(bad)}. It's the closest I have.` : start;
}

/** Adds the new wishes to the old ones. A tighter diet stays, and allergies are never dropped. */
export function merge(before: Wants, next: Wants): Wants {
  const allergens = [...new Set([...(before.allergens ?? []), ...normalizeAllergens(next.allergens ?? [])])];
  const clean = Object.fromEntries(Object.entries(next).filter(([, v]) => v !== undefined && v !== null && v !== ""));
  return {
    ...before,
    ...clean,
    // A named dish beats "snack or meal", and a new kind of food replaces an old dish name.
    ...(next.words ? { type: undefined, surprise: false } : next.type ? { words: undefined } : {}),
    diet: before.diet ? stricterDiet(before.diet, next.diet) : next.diet,
    allergens: allergens.length ? allergens : undefined,
  };
}

/** Limits that must hold whatever the AI says: price, diet and allergies written in the message. */
export function limitsIn(text: string): Wants {
  const limits = orderLimits(null, text);
  return { diet: limits.diet, allergens: limits.allergens, maxToPay: limits.budget ? limits.budget / 100 : undefined };
}

const FILLER = new Set("want some something give please food order need would like have with from near good nice best tasty today chahiye khana kuch mujhe".split(" "));

/** Reads a message with plain rules. Used when no AI is connected or it fails. */
export function understand(text: string, foods: Food[]): Wants {
  const t = text.toLowerCase();
  const wants: Wants = limitsIn(text);
  if (/\b(sweet|dessert|meetha|mithai|cake)/.test(t)) wants.type = "sweet";
  else if (/\b(snack|light|chaat)/.test(t)) wants.type = "snack";
  else if (/\b(meal|lunch|dinner|hungry|filling|heavy)\b/.test(t)) wants.type = "meal";
  if (wantsSpicy(text)) wants.heat = "spicy";
  else if (/\b(mild|spicy|teekha|tikha)\b/.test(t)) wants.heat = "mild";
  const minutes = t.match(/(\d+)\s*min/);
  if (minutes) wants.maxMinutes = Number(minutes[1]);
  else if (/\b(quick|fast|soon|jaldi)/.test(t)) wants.maxMinutes = 30;
  if (/\b(surprise|anything|whatever)\b/.test(t)) wants.surprise = true;
  // Skip words that came after "no" or "without", then keep the ones that name real food.
  const asked = t.replace(/\b(no|not|without|avoid|allergic to|bina)\s+\w+/g, " ").match(/[a-z]{4,}/g) ?? [];
  const menu = new Set(foods.flatMap((f) => `${f.base} ${f.serves}`.toLowerCase().match(/[a-z]{4,}/g) ?? []));
  const named = asked.filter((w) => !["food", "foods", "street", "sweet", "healthy"].includes(w) && (menu.has(w) || menu.has(w.replace(/s$/, ""))));
  if (named.length) wants.words = [...new Set(named)].join(" ");
  else if (saysNothing(wants)) {
    // Maybe a dish we don't have, like biryani in a city without any. Keep it, so we can say so.
    const rest = asked.filter((w) => !FILLER.has(w));
    if (rest.length === 1) wants.words = rest[0];
  }
  return wants;
}

export const saysNothing = (w: Wants) => !Object.values(w).some((v) => (Array.isArray(v) ? v.length : v));
