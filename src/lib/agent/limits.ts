import { ALLERGEN_SYNONYMS, CANONICAL_DIETS } from "@/lib/constants";
import type { AuthUser } from "@/lib/auth/session";
import type { OrderLimits } from "@/db/schema";

// Only narrow explicit order constraints. Never weaken the stored profile.
export function orderLimits(previous: OrderLimits | null, message: string): OrderLimits {
  const limits = { ...previous };
  const amount =
    message.match(
      /\b(?:under|below|within|up to|at most|max(?:imum)?|budget(?: of)?)\s*(?:₹|rs\.?|inr)?\s*(\d[\d,]*(?:\.\d{1,2})?)(?![\d.]|\s*(?:min|hour|km))/i
    ) ??
    message.match(
      /(?:₹|rs\.?|inr)?\s*(\d[\d,]*(?:\.\d{1,2})?)\s*(?:rs\.?|rupees?|inr)?\s*ke\s+(?:andar|neeche|under|below)\b/i
    );
  if (amount) {
    const paise = Math.round(Number(amount[1].replaceAll(",", "")) * 100);
    if (paise > 0 && Number.isSafeInteger(paise)) limits.budget = paise;
  }
  const text = message.toLowerCase().replace(/\bnon[ -]?veg(?:etarian)?\b/g, "");
  if (/\b(?:jain|bina\s+(?:pyaaz|pyaz)(?:\s+(?:aur\s+|and\s+)?(?:lehsun|lahsun))?)\b/.test(text)) {
    limits.diet = "jain";
  } else if (/\b(?:veg|vegetarian|shakahari)\b/.test(text) && limits.diet !== "jain") {
    limits.diet = "veg";
  }
  const exclusions = new Set(limits.allergens ?? []);
  for (const [allergen, terms] of Object.entries(ALLERGEN_SYNONYMS)) {
    const term = "(?:" + terms.join("|") + ")";
    if (new RegExp("\\b(?:(?:no|without|avoid|allergic to|bina)\\s+" + term +
      "|" + term + "[- ](?:free|allergy))\\b").test(text)) exclusions.add(allergen);
  }
  if (exclusions.size) limits.allergens = [...exclusions];
  return limits;
}

export function applyLimits(user: AuthUser, limits: OrderLimits): AuthUser {
  const diet = limits.diet && CANONICAL_DIETS.indexOf(limits.diet) < CANONICAL_DIETS.indexOf(user.diet)
    ? limits.diet : user.diet;
  return {
    ...user, diet,
    allergens: [...new Set([...user.allergens, ...(limits.allergens ?? [])])],
    defaultBudgetPaise: limits.budget ? Math.min(limits.budget, user.defaultBudgetPaise ?? Infinity) : user.defaultBudgetPaise,
    chatBudgetPaise: limits.budget,
  };
}
