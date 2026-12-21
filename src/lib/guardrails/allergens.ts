import { ALLERGEN_SYNONYMS, normalizeAllergenToken, normalizeAllergens } from "@/lib/constants";

export interface AllergenCheckDish {
  name: string;
  allergens: string[];
}

const EXEMPT_COMPOUNDS_RE =
  /\b(eggplants?|nutmeg|coconuts?|butternuts?|butterflies|cream\s+of\s+tartar)\b/gi;

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function getTermsForCanonicalAllergen(canonical: string): string[] {
  const synonyms = ALLERGEN_SYNONYMS[canonical];
  if (synonyms && synonyms.length > 0) {
    // Sort longest first so multi-word and plural negations strip cleanly.
    return [...new Set(synonyms.map((s) => s.toLowerCase()))].sort((a, b) => b.length - a.length);
  }
  return [canonical];
}

function stripSingleTermNegations(text: string, terms: string[]): string {
  let result = text;
  for (const term of terms) {
    const escaped = escapeRegex(term);
    const negationRe = new RegExp(
      `\\b(?:${escaped}[-\\s]+free|(?:no|without|free\\s+of|zero)\\s+${escaped})\\b`,
      "gi"
    );
    result = result.replace(negationRe, " ");
  }
  return result;
}

/**
 * Two-layer deterministic allergen conflict check.
 * Layer 1 (authoritative win): normalized intersection of userAllergens and dish.allergens.
 * Layer 2 (catalog-only): scans dish.name (NEVER scans user-supplied add_to_cart.notes)
 * with exempt-compound stripping, single-term negation stripping, and word-boundary matching.
 */
export function getAllergenConflicts(
  userAllergens: string[],
  dish: AllergenCheckDish
): string[] {
  const normalizedUser = normalizeAllergens(userAllergens);
  if (normalizedUser.length === 0) {
    return [];
  }

  const normalizedDishAllergens = new Set<string>(
    dish.allergens.map((a) => normalizeAllergenToken(a)).filter((a) => a.length > 0)
  );

  const conflicts = new Set<string>();

  // Layer 1: Authoritative dish.allergens check (never suppressed by Layer 2).
  for (const userAllergen of normalizedUser) {
    if (normalizedDishAllergens.has(userAllergen)) {
      conflicts.add(userAllergen);
    }
  }

  // Layer 2: Catalog-only text scan on dish.name.
  const baseText = dish.name.toLowerCase().replace(EXEMPT_COMPOUNDS_RE, " ");
  for (const userAllergen of normalizedUser) {
    if (conflicts.has(userAllergen)) {
      continue;
    }
    const terms = getTermsForCanonicalAllergen(userAllergen);
    const cleaned = stripSingleTermNegations(baseText, terms);
    for (const term of terms) {
      const termRe = new RegExp(`\\b${escapeRegex(term)}\\b`, "i");
      if (termRe.test(cleaned)) {
        conflicts.add(userAllergen);
        break;
      }
    }
  }

  return [...conflicts].sort();
}
