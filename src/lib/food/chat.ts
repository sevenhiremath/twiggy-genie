import type { Bill, DietType, OrderLimits } from "@/db/schema";
import type { ToolTraceEntry } from "@/lib/agent/turn";
import { stricterDiet } from "@/lib/guardrails/diet";
import { rupees, type Food } from "./pick";

/** The dishes a reply names. Only dishes the menu search really returned can show, newest first in `ids`. */
export function dishesIn(text: string, ids: string[], foods: Food[], most = 12): Food[] {
  const byId = new Map(foods.map((f) => [f.id, f]));
  const seen = [...new Set(ids)].flatMap((id) => byId.get(id) ?? []);
  let rest = text.toLowerCase();
  const found: { at: number; food: Food }[] = [];
  // Longest names first, so "Vada Pav (Combo)" doesn't also bring up "Vada Pav".
  for (const name of [...new Set(seen.map((f) => f.name.toLowerCase()))].sort((a, b) => b.length - a.length)) {
    const at = rest.indexOf(name);
    if (at < 0) continue;
    rest = rest.replaceAll(name, " ".repeat(name.length));
    const same = seen.filter((f) => f.name.toLowerCase() === name);
    // Many places cook the same dish. Trust the place the reply names.
    const named = same.filter((f) => text.toLowerCase().includes(f.place.toLowerCase()));
    for (const food of named.length ? named : same.slice(0, 1)) found.push({ at, food });
  }
  return found.sort((a, b) => a.at - b.at).slice(0, most).map((x) => x.food);
}

const STOPPED: Record<string, string> = {
  MIXED_RESTAURANT_CART: "one restaurant per order",
  BUDGET_EXCEEDED: "over your budget",
  DIET_VIOLATION: "doesn't fit your diet",
  ALLERGEN_CONFLICT: "has something you avoid",
  CONFIRMATION_REQUIRED: "needs your yes first",
};

/** What the AI did for one reply, in plain words. */
export function whatIDid(traces: ToolTraceEntry[]): string[] {
  const lines = traces.map((t) => {
    if (!t.ok) return `Stopped: ${STOPPED[t.error_code ?? ""] ?? "that didn't work"}`;
    const n = t.dish_ids?.length ?? 0;
    switch (t.tool_name) {
      case "search_restaurants": return `Searched places near you and found ${n} ${n === 1 ? "dish" : "dishes"}`;
      case "match_words": return `Matched your words to the menu and picked ${n}`;
      case "get_menu": return `Read a menu with ${n} ${n === 1 ? "dish" : "dishes"}`;
      case "add_to_cart": return "Changed your cart";
      case "view_cart": return "Looked at your cart";
      case "preview_order": return "Checked the total. Nothing is ordered until you say yes";
      case "place_order": return "Placed the order after you said yes";
      case "track_order": return "Checked your order";
      case "cancel_order": return "Cancelled your order";
      default: return "Did one more check";
    }
  });
  return [...new Set(lines)];
}

const DIET_WORDS: Record<DietType, string> = { jain: "Jain only", veg: "veg only", eggetarian: "no meat", nonveg: "" };

/** The rules every reply has to keep: your profile plus what you said in this chat. */
export function limitWords(
  user: { diet: DietType; allergens: string[]; default_budget_inr: number | null },
  chat: OrderLimits | null
): string {
  const budget = Math.min(user.default_budget_inr ?? Infinity, chat?.budget ? chat.budget / 100 : Infinity);
  const words = [
    DIET_WORDS[stricterDiet(user.diet, chat?.diet)],
    ...new Set([...user.allergens, ...(chat?.allergens ?? [])].map((a) => `no ${a.replace("_", " ")}`)),
    budget < Infinity ? `up to ${rupees(budget)}` : "",
  ].filter(Boolean).join(", ");
  return words && words[0].toUpperCase() + words.slice(1);
}

/** The AI's own words, without the text copy of the bill that comes after them. */
export function beforeBill(text: string, bill: Bill): string {
  const at = text.lastIndexOf(`${bill.place}\n`);
  return (at < 0 ? text : text.slice(0, at)).trim();
}

const CART_TOOLS = new Set(["add_to_cart", "update_cart_item", "remove_from_cart", "clear_cart", "place_order"]);

/** Whether a tool call changed the cart, so the live cart panel should reload. */
export function cartChanged(trace: ToolTraceEntry): boolean {
  return trace.ok && CART_TOOLS.has(trace.tool_name);
}
