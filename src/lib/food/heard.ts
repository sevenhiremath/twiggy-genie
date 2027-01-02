import { getAllergenConflicts } from "@/lib/guardrails/allergens";
import { isDietAllowed } from "@/lib/guardrails/diet";
import { heatOf, limitsIn, merge, saysNothing, search, typeOf, understand, type Food, type Wants } from "./pick";

export type Sort = "price" | "min" | "km";

/** What a search means: dishes from the menu, plus the limits someone typed. */
export interface Heard {
  dishes: string[];
  wants: Wants;
  sort?: Sort;
  /** Something they named that isn't on the menu. */
  missing?: string;
  byRules?: boolean;
}

/** Adds the limits written in the search, in case the AI missed one. */
export function withLimits(text: string, heard: Heard): Heard {
  return { ...heard, wants: merge(heard.wants, limitsIn(text)) };
}

const ALL_FOODS = /\b(menu|list|everything|all\s+foods?|all\s+dishes?)\b/i;

/** Reads a search with plain rules. Used when the AI doesn't answer. */
export function hearByRules(text: string, foods: Food[]): Heard {
  const wants = understand(text, foods);
  if (ALL_FOODS.test(text) && (!wants.words || ALL_FOODS.test(wants.words))) {
    return { dishes: [...new Set(foods.map((f) => f.base))], wants: { ...wants, words: undefined }, byRules: true };
  }
  const fits = saysNothing(wants) ? [] : (wants.words ? search(foods, wants.words) : foods).filter((f) => !wants.type || typeOf(f) === wants.type);
  return { dishes: [...new Set(fits.map((f) => f.base))], wants, byRules: true };
}

/** The dishes for a search. Diet and allergies always hold. Price, time and spice can miss, and then `close` is true. */
export function fitting(foods: Food[], { dishes, wants }: Heard): { list: Food[]; close: boolean } {
  const list = foods.filter((f) =>
    dishes.includes(f.base) &&
    (!wants.diet || isDietAllowed(wants.diet, { vegType: f.vegType, jainFriendly: f.jain })) &&
    getAllergenConflicts(wants.allergens ?? [], f).length === 0
  );
  const misses = (f: Food) =>
    Number(f.toPay > (wants.maxToPay ?? Infinity)) +
    Number(f.minutes > (wants.maxMinutes ?? Infinity)) +
    Number(!!wants.heat && heatOf(f.spice) !== wants.heat);
  const fewest = Math.min(...list.map(misses));
  return { list: list.filter((f) => misses(f) === fewest), close: list.length > 0 && fewest > 0 };
}
