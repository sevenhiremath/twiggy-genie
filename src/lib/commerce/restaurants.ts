import { eq, inArray } from "drizzle-orm";
import { getDb, withDbReadRetry } from "@/db";
import { dishes, restaurants, type DietType, type VegType } from "@/db/schema";
import type { AuthUser } from "@/lib/auth/session";
import { DomainError } from "@/lib/errors";
import { getAllergenConflicts } from "@/lib/guardrails/allergens";
import { getRestaurantDietTags, isDietAllowed } from "@/lib/guardrails/diet";
import {
  computeDistanceKm,
  computeRestaurantEta,
  computeSingleDishEta,
  computeTravelMinutes,
} from "@/lib/guardrails/eta";
import {
  computeSingleDishEstimatedTotalPaise,
  deliveryFeePaiseForDistance,
  paiseToInr,
} from "@/lib/guardrails/pricing";
import type { GetMenuData, SearchRestaurantsData } from "@/lib/mcp/schemas";

export interface SearchRestaurantsInput {
  query?: string;
  cuisine?: string;
  veg_only?: boolean;
  jain_only?: boolean;
  open_only?: boolean;
  min_rating?: number;
  max_eta_minutes?: number;
  max_price?: number;
  max_price_for_one?: number;
  price_band?: number;
  min_spice_level?: number;
  max_spice_level?: number;
  sort_by?: "rating" | "eta" | "price";
  limit?: number;
}

export interface GetMenuInput {
  restaurant_id: string;
  include_unavailable?: boolean;
  safe_only?: boolean;
}

const QUERY_STOPWORDS = new Set([
  "food",
  "meal",
  "breakfast",
  "lunch",
  "dinner",
  "snack",
  "snacks",
  "order",
  "get",
  "me",
  "something",
  "under",
  "below",
  "without",
  "free",
  "no",
  "allergic",
  "to",
  "for",
  "two",
  "please",
  "want",
  "a",
  "an",
  "the",
  "in",
  "from",
  "of",
  "with",
  "i",
  "am",
  "my",
  "near",
  "fast",
  "quick",
  "minutes",
  "min",
]);

interface ParsedQuery {
  tokens: string[];
  vegOnly: boolean;
  jainOnly: boolean;
  minSpiceLevel?: number;
  maxSpiceLevel?: number;
  inferredCuisine?: string;
  inferredMaxPrice?: number;
  inferredMaxEtaMinutes?: number;
}

function parseSemanticQuery(rawQuery: string): ParsedQuery {
  let working = rawQuery.replace(/\0/g, " ").toLowerCase();
  let vegOnly = false;
  let jainOnly = false;
  let minSpiceLevel: number | undefined;
  let maxSpiceLevel: number | undefined;
  let inferredCuisine: string | undefined;
  let inferredMaxPrice: number | undefined;
  let inferredMaxEtaMinutes: number | undefined;

  const priceMatch = working.match(
    /\b(?:under|below)\s*(?:rs\.?|inr|₹)?\s*(\d+(?:\.\d+)?)\b|\b(?:rs\.?|inr|₹)?\s*(\d+(?:\.\d+)?)\s*(?:rs\.?|rupees?|inr)?\s*ke\s+(?:andar|neeche|under|below)\b/i
  );
  if (priceMatch) {
    const val = Number(priceMatch[1] ?? priceMatch[2]);
    if (Number.isFinite(val) && val > 0) {
      inferredMaxPrice = val;
    }
    working = working.replace(
      /\b(?:under|below)\s*(?:rs\.?|inr|₹)?\s*\d+(?:\.\d+)?\b|\b(?:rs\.?|inr|₹)?\s*\d+(?:\.\d+)?\s*(?:rs\.?|rupees?|inr)?\s*ke\s+(?:andar|neeche|under|below)\b/gi,
      " "
    );
  }

  const etaMatch = working.match(/\b(?:in\s+)?(\d+)\s*(?:mins?|minutes?)\b/i);
  if (etaMatch) {
    const val = Number(etaMatch[1]);
    if (Number.isFinite(val) && val >= 1 && val <= 180) {
      inferredMaxEtaMinutes = Math.round(val);
    }
    working = working.replace(/\b(?:in\s+)?\d+\s*(?:mins?|minutes?)\b/gi, " ");
  }

  const jainRe = /\b(jain|bina\s+(?:pyaaz|pyaz)(?:\s+(?:aur\s+|and\s+)?(?:lehsun|lahsun))?)\b/gi;
  if (jainRe.test(working)) {
    jainOnly = true;
    working = working.replace(jainRe, " ");
  }

  // Match veg/vegetarian/shakahari when NOT preceded by "non" / "non-" / "non ".
  const vegRe = /(?<!\bnon[-\s]?)\b(veg|vegetarian|shakahari)\b/gi;
  if (vegRe.test(working)) {
    vegOnly = true;
    working = working.replace(vegRe, " ");
  }

  // Match mild/light/kam teekha/less spicy before generic spicy so "less spicy" doesn't trigger minSpice.
  const mildRe = /\b(mild|light|kam\s+teekha|kam\s+tikha|less\s+spicy|not\s+spicy)\b/gi;
  if (mildRe.test(working)) {
    maxSpiceLevel = 2;
    working = working.replace(mildRe, " ");
  }

  const spicyRe = /\b(spicy|hot|teekha|tikha)\b/gi;
  if (spicyRe.test(working)) {
    minSpiceLevel = 3;
    working = working.replace(spicyRe, " ");
  }

  const dessertRe = /\b(dessert|desserts|sweet|meetha|mithai)\b/gi;
  if (dessertRe.test(working)) {
    inferredCuisine = "Desserts";
    working = working.replace(dessertRe, " ");
  }

  const tokens = working
    .replace(/[^a-z0-9\s]+/g, " ")
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0 && !QUERY_STOPWORDS.has(t));

  return {
    tokens: [...new Set(tokens)],
    vegOnly,
    jainOnly,
    minSpiceLevel,
    maxSpiceLevel,
    inferredCuisine,
    inferredMaxPrice,
    inferredMaxEtaMinutes,
  };
}

function tokenMatchesText(token: string, textLower: string): boolean {
  if (textLower.includes(token)) {
    return true;
  }
  // Simple plural fold (e.g. "biryanis" -> "biryani", "dosas" -> "dosa").
  if (token.length > 3 && token.endsWith("s") && textLower.includes(token.slice(0, -1))) {
    return true;
  }
  return false;
}

interface DishRow {
  id: string;
  restaurantId: string;
  name: string;
  vegType: VegType;
  jainFriendly: boolean;
  spiceLevel: number;
  allergens: string[];
  pricePaise: number;
  prepMinutes: number;
  rating: number;
  isAvailable: boolean;
}

function dishPassesExplicitFilters(
  dish: DishRow,
  travelMinutes: number,
  deliveryFeePaise: number,
  filters: {
    vegOnly: boolean;
    jainOnly: boolean;
    minSpiceLevel?: number;
    maxSpiceLevel?: number;
    effectiveMaxPricePaise?: number;
    maxEtaMinutes?: number;
  }
): boolean {
  if (!dish.isAvailable) return false;
  if (filters.jainOnly && !(dish.vegType === "veg" && dish.jainFriendly)) return false;
  if (filters.vegOnly && dish.vegType !== "veg") return false;
  if (filters.minSpiceLevel !== undefined && dish.spiceLevel < filters.minSpiceLevel) return false;
  if (filters.maxSpiceLevel !== undefined && dish.spiceLevel > filters.maxSpiceLevel) return false;
  if (filters.maxEtaMinutes !== undefined) {
    const dishEta = computeSingleDishEta(dish.prepMinutes, travelMinutes);
    if (dishEta > filters.maxEtaMinutes) return false;
  }
  if (filters.effectiveMaxPricePaise !== undefined) {
    const toPayPaise = computeSingleDishEstimatedTotalPaise(dish.pricePaise, deliveryFeePaise);
    if (toPayPaise > filters.effectiveMaxPricePaise) return false;
  }
  return true;
}

interface EvaluatedRestaurant {
  out: SearchRestaurantsData["restaurants"][number];
  isOpen: boolean;
  rawRow: typeof restaurants.$inferSelect;
  exactMatch: boolean;
  dishOrCuisineMatch: boolean;
  matchedTokenCount: number;
  minMatchingPricePaise: number;
}

function evaluateRestaurant(
  authUser: AuthUser,
  rest: typeof restaurants.$inferSelect,
  restDishes: DishRow[],
  tokens: string[],
  effectiveCuisineLower: string | undefined,
  filters: {
    vegOnly: boolean;
    jainOnly: boolean;
    minSpiceLevel?: number;
    maxSpiceLevel?: number;
    effectiveMaxPricePaise?: number;
    maxEtaMinutes?: number;
    hasDishLevelFilter: boolean;
  }
): EvaluatedRestaurant | null {
  const distanceKm = computeDistanceKm(rest.lat, rest.lng, authUser.lat, authUser.lng);
  const travelMinutes = computeTravelMinutes(distanceKm);
  const deliveryFeePaise = deliveryFeePaiseForDistance(distanceKm);
  const availableDishes = restDishes.filter((d) => d.isAvailable);

  const safeDishes = availableDishes.filter(
    (d) => isDietAllowed(authUser.diet, d) && getAllergenConflicts(authUser.allergens, d).length === 0
  );
  const safeDishIds = new Set(safeDishes.map((d) => d.id));

  const cuisineLower = rest.cuisine.toLowerCase();
  const restNameLower = rest.name.toLowerCase();

  // Cuisine match check (strict when cuisine filter is provided).
  if (effectiveCuisineLower && !cuisineLower.includes(effectiveCuisineLower)) {
    return null;
  }

  // Filter dishes by explicit dish-level constraints (available, veg/jain, spice, 1-item to_pay max price, max ETA).
  const constraintDishes = availableDishes.filter((d) =>
    dishPassesExplicitFilters(d, travelMinutes, deliveryFeePaise, filters)
  );
  const safeConstraintDishes = constraintDishes.filter((d) => safeDishIds.has(d.id));

  // If explicit dish-level filters are active and no dish passes them at all, exclude restaurant.
  if (filters.hasDishLevelFilter && constraintDishes.length === 0) {
    return null;
  }

  // Token matching across dish.name, restaurant.cuisine, restaurant.name.
  let exactMatch = true;
  let dishOrCuisineMatch = Boolean(effectiveCuisineLower);
  let matchedTokenCount = 0;
  let matchedDishesPool = safeConstraintDishes;

  if (tokens.length > 0) {
    const tokensInCuisine = tokens.filter((t) => tokenMatchesText(t, cuisineLower));
    const tokensInRestName = tokens.filter((t) => tokenMatchesText(t, restNameLower));
    const allTokensInCuisine = tokensInCuisine.length === tokens.length;

    // For each dish in safeConstraintDishes, count how many query tokens match (dish.name OR cuisine).
    const scoredSafeDishes = safeConstraintDishes
      .map((d) => {
        const nameLower = d.name.toLowerCase();
        const combined = `${nameLower} ${cuisineLower}`;
        const hitsInDish = tokens.filter((t) => tokenMatchesText(t, nameLower)).length;
        const hitsInDishOrCuisine = tokens.filter((t) => tokenMatchesText(t, combined)).length;
        const hitsAnywhere = tokens.filter(
          (t) =>
            tokenMatchesText(t, nameLower) ||
            tokenMatchesText(t, cuisineLower) ||
            tokenMatchesText(t, restNameLower)
        ).length;
        return { dish: d, hitsInDish, hitsInDishOrCuisine, hitsAnywhere };
      })
      .filter((s) => s.hitsAnywhere > 0);

    // Also inspect all constraintDishes (even unsafe) so soy-allergic Chinese searches still match the restaurant
    // with safe_dish_count_for_user === 0.
    const scoredAllConstraintDishes = constraintDishes.map((d) => {
      const nameLower = d.name.toLowerCase();
      const hitsInDishOrCuisine = tokens.filter(
        (t) => tokenMatchesText(t, nameLower) || tokenMatchesText(t, cuisineLower)
      ).length;
      const hitsAnywhere = tokens.filter(
        (t) =>
          tokenMatchesText(t, nameLower) ||
          tokenMatchesText(t, cuisineLower) ||
          tokenMatchesText(t, restNameLower)
      ).length;
      return { dish: d, hitsInDishOrCuisine, hitsAnywhere };
    });

    const maxAnywhereAcrossAll = Math.max(
      0,
      tokens.filter(
        (t) => tokenMatchesText(t, cuisineLower) || tokenMatchesText(t, restNameLower)
      ).length,
      ...scoredAllConstraintDishes.map((s) => s.hitsAnywhere)
    );

    if (maxAnywhereAcrossAll === 0) {
      return null;
    }

    const maxDishOrCuisineAcrossAll = Math.max(
      tokensInCuisine.length,
      ...scoredAllConstraintDishes.map((s) => s.hitsInDishOrCuisine)
    );

    exactMatch = maxAnywhereAcrossAll === tokens.length;
    dishOrCuisineMatch =
      allTokensInCuisine || maxDishOrCuisineAcrossAll === tokens.length || (exactMatch && maxDishOrCuisineAcrossAll > 0 && tokensInRestName.length < tokens.length);
    matchedTokenCount = maxAnywhereAcrossAll;

    const exactSafeDishes = scoredSafeDishes
      .filter((s) => s.hitsAnywhere === tokens.length)
      .sort((a, b) => {
        if (b.hitsInDish !== a.hitsInDish) return b.hitsInDish - a.hitsInDish;
        if (b.dish.rating !== a.dish.rating) return b.dish.rating - a.dish.rating;
        return a.dish.pricePaise - b.dish.pricePaise;
      })
      .map((s) => s.dish);

    if (exactSafeDishes.length > 0) {
      matchedDishesPool = exactSafeDishes;
    } else {
      const partialSafeDishes = scoredSafeDishes
        .sort((a, b) => {
          if (b.hitsAnywhere !== a.hitsAnywhere) return b.hitsAnywhere - a.hitsAnywhere;
          if (b.hitsInDish !== a.hitsInDish) return b.hitsInDish - a.hitsInDish;
          if (b.dish.rating !== a.dish.rating) return b.dish.rating - a.dish.rating;
          return a.dish.pricePaise - b.dish.pricePaise;
        })
        .map((s) => s.dish);
      // If query matched only cuisine/restaurant name and not specific dish tokens, fall back to safe constraint dishes.
      matchedDishesPool = partialSafeDishes.length > 0 ? partialSafeDishes : safeConstraintDishes;
    }
  } else {
    matchedDishesPool = [...safeConstraintDishes].sort((a, b) => {
      if (b.rating !== a.rating) return b.rating - a.rating;
      return a.pricePaise - b.pricePaise;
    });
  }

  // When explicit dish-level filter is active and there are NO safe matching dishes, keep restaurant only if
  // no dish-level price/veg/jain/spice/eta filter was contradicted by safety? Better: retain cuisine matches
  // with safe_dish_count_for_user === 0 (e.g. soy-allergic Chinese) and sort them below > 0.
  const matchingDishes = matchedDishesPool.slice(0, 5).map((d) => ({
    id: d.id,
    name: d.name,
    price_inr: paiseToInr(d.pricePaise),
    estimated_total_inr: paiseToInr(
      computeSingleDishEstimatedTotalPaise(d.pricePaise, deliveryFeePaise)
    ),
    veg_type: d.vegType,
    jain_friendly: d.jainFriendly,
    spice_level: d.spiceLevel,
    prep_minutes: d.prepMinutes,
    eta_minutes: computeSingleDishEta(d.prepMinutes, travelMinutes),
    rating: Number(d.rating),
    allergens: [...d.allergens],
  }));

  const etaPrepSource =
    matchingDishes.length > 0
      ? matchingDishes.map((d) => d.prep_minutes)
      : constraintDishes.length > 0
        ? constraintDishes.map((d) => d.prepMinutes)
        : availableDishes.map((d) => d.prepMinutes);

  const etaMinutes = computeRestaurantEta(etaPrepSource, travelMinutes);

  const avgPricePaise =
    availableDishes.length > 0
      ? availableDishes.reduce((sum, d) => sum + d.pricePaise, 0) / availableDishes.length
      : 0;

  const minMatchingPricePaise =
    matchingDishes.length > 0
      ? Math.min(...matchedDishesPool.slice(0, 5).map((d) => d.pricePaise))
      : availableDishes.length > 0
        ? Math.min(...availableDishes.map((d) => d.pricePaise))
        : Number.MAX_SAFE_INTEGER;

  return {
    out: {
      id: rest.id,
      name: rest.name,
      cuisine: rest.cuisine,
      city: rest.city,
      description: rest.description,
      is_open: rest.isOpen,
      open_hours: rest.openHours,
      rating: Number(rest.rating),
      price_band: rest.priceBand,
      distance_km: distanceKm,
      eta_minutes: etaMinutes,
      delivery_fee_inr: paiseToInr(deliveryFeePaise),
      avg_price_for_one_inr: Math.round(avgPricePaise / 100),
      diet_tags: getRestaurantDietTags(availableDishes),
      safe_dish_count_for_user: safeDishes.length,
      matching_dishes: matchingDishes,
    },
    isOpen: rest.isOpen,
    rawRow: rest,
    exactMatch,
    dishOrCuisineMatch,
    matchedTokenCount,
    minMatchingPricePaise,
  };
}

export async function searchRestaurants(
  authUser: AuthUser,
  input: SearchRestaurantsInput = {}
): Promise<SearchRestaurantsData> {
  const openOnly = input.open_only ?? true;
  const sortBy = input.sort_by ?? "rating";
  const limit = Math.min(25, Math.max(1, input.limit ?? 10));

  const parsedQuery = input.query ? parseSemanticQuery(input.query) : {
    tokens: [],
    vegOnly: false,
    jainOnly: false,
    minSpiceLevel: undefined,
    maxSpiceLevel: undefined,
    inferredCuisine: undefined,
    inferredMaxPrice: undefined,
    inferredMaxEtaMinutes: undefined,
  };

  const vegOnly = Boolean(input.veg_only || parsedQuery.vegOnly);
  const jainOnly = Boolean(input.jain_only || parsedQuery.jainOnly);
  const minSpiceLevel =
    input.min_spice_level !== undefined && parsedQuery.minSpiceLevel !== undefined
      ? Math.max(input.min_spice_level, parsedQuery.minSpiceLevel)
      : (input.min_spice_level ?? parsedQuery.minSpiceLevel);
  const maxSpiceLevel =
    input.max_spice_level !== undefined && parsedQuery.maxSpiceLevel !== undefined
      ? Math.min(input.max_spice_level, parsedQuery.maxSpiceLevel)
      : (input.max_spice_level ?? parsedQuery.maxSpiceLevel);

  const effectiveCuisine = (input.cuisine?.trim() || parsedQuery.inferredCuisine || undefined);
  const effectiveCuisineLower = effectiveCuisine?.toLowerCase();

  const priceCandidates = [
    input.max_price,
    input.max_price_for_one,
    parsedQuery.inferredMaxPrice,
  ].filter((v): v is number => v !== undefined);
  const effectiveMaxPriceInr =
    priceCandidates.length > 0 ? Math.min(...priceCandidates) : undefined;
  const effectiveMaxPricePaise =
    effectiveMaxPriceInr !== undefined ? Math.round(effectiveMaxPriceInr * 100) : undefined;

  const etaCandidates = [
    input.max_eta_minutes,
    parsedQuery.inferredMaxEtaMinutes,
  ].filter((v): v is number => v !== undefined);
  const effectiveMaxEtaMinutes =
    etaCandidates.length > 0 ? Math.min(...etaCandidates) : undefined;

  const hasDishLevelFilter =
    vegOnly ||
    jainOnly ||
    minSpiceLevel !== undefined ||
    maxSpiceLevel !== undefined ||
    effectiveMaxPricePaise !== undefined ||
    effectiveMaxEtaMinutes !== undefined;

  const cityRestaurants = await withDbReadRetry(() =>
    getDb().select().from(restaurants).where(eq(restaurants.city, authUser.city))
  );

  const eligibleRestaurants = cityRestaurants.filter((r) => {
    if (input.min_rating !== undefined && r.rating < input.min_rating) return false;
    if (input.price_band !== undefined && r.priceBand !== input.price_band) return false;
    return true;
  });

  if (eligibleRestaurants.length === 0) {
    return {
      city: authUser.city,
      exact_match: parsedQuery.tokens.length === 0,
      total_count: 0,
      open_count_in_results: 0,
      restaurants: [],
      closed_matches: [],
    };
  }

  const restIds = eligibleRestaurants.map((r) => r.id);
  const allDishes = await withDbReadRetry(() =>
    getDb().select().from(dishes).where(inArray(dishes.restaurantId, restIds))
  );

  const dishesByRestaurant = new Map<string, DishRow[]>();
  for (const dish of allDishes) {
    const existing = dishesByRestaurant.get(dish.restaurantId);
    if (existing) {
      existing.push(dish);
    } else {
      dishesByRestaurant.set(dish.restaurantId, [dish]);
    }
  }

  const evaluated = eligibleRestaurants
    .map((rest) =>
      evaluateRestaurant(
        authUser,
        rest,
        dishesByRestaurant.get(rest.id) ?? [],
        parsedQuery.tokens,
        effectiveCuisineLower,
        {
          vegOnly,
          jainOnly,
          minSpiceLevel,
          maxSpiceLevel,
          effectiveMaxPricePaise,
          maxEtaMinutes: effectiveMaxEtaMinutes,
          hasDishLevelFilter,
        }
      )
    )
    .filter((entry): entry is EvaluatedRestaurant => entry !== null);

  // Separate open vs closed when open_only is true.
  const openEvaluated = openOnly ? evaluated.filter((e) => e.isOpen) : evaluated;
  const closedEvaluated = openOnly ? evaluated.filter((e) => !e.isOpen) : [];

  const exactOpen = openEvaluated.filter((e) => e.exactMatch);
  const useExact = parsedQuery.tokens.length === 0 || exactOpen.length > 0;
  const selectedPool = useExact ? exactOpen : openEvaluated;

  const sorted = [...selectedPool].sort((a, b) => {
    // 1. Restaurants with safe dishes above 0-safe restaurants.
    const aHasSafe = a.out.safe_dish_count_for_user > 0 ? 1 : 0;
    const bHasSafe = b.out.safe_dish_count_for_user > 0 ? 1 : 0;
    if (bHasSafe !== aHasSafe) return bHasSafe - aHasSafe;

    // 1b. When dish-level filters are active, rank restaurants with matching dishes above those with 0.
    if (hasDishLevelFilter) {
      const aHasMatching = a.out.matching_dishes.length > 0 ? 1 : 0;
      const bHasMatching = b.out.matching_dishes.length > 0 ? 1 : 0;
      if (bHasMatching !== aHasMatching) return bHasMatching - aHasMatching;
    }

    // 2. When text query is present, prefer higher matchedTokenCount and dish/cuisine matches above name-only.
    if (parsedQuery.tokens.length > 0) {
      if (!useExact && b.matchedTokenCount !== a.matchedTokenCount) {
        return b.matchedTokenCount - a.matchedTokenCount;
      }
      const aDishCuisine = a.dishOrCuisineMatch ? 1 : 0;
      const bDishCuisine = b.dishOrCuisineMatch ? 1 : 0;
      if (bDishCuisine !== aDishCuisine) return bDishCuisine - aDishCuisine;
    }

    // 3. Open above closed (when open_only === false).
    const aOpen = a.isOpen ? 1 : 0;
    const bOpen = b.isOpen ? 1 : 0;
    if (bOpen !== aOpen) return bOpen - aOpen;

    // 4. Requested sort_by.
    if (sortBy === "eta") {
      if (a.out.eta_minutes !== b.out.eta_minutes) return a.out.eta_minutes - b.out.eta_minutes;
      return b.out.rating - a.out.rating;
    }
    if (sortBy === "price") {
      if (a.minMatchingPricePaise !== b.minMatchingPricePaise) {
        return a.minMatchingPricePaise - b.minMatchingPricePaise;
      }
      return b.out.rating - a.out.rating;
    }
    if (b.out.rating !== a.out.rating) return b.out.rating - a.out.rating;
    return a.out.eta_minutes - b.out.eta_minutes;
  });

  const sliced = sorted.slice(0, limit).map((e) => e.out);

  const closedMatchesPool = closedEvaluated.filter((e) =>
    useExact ? true : e.matchedTokenCount > 0
  );
  const closedExact = closedMatchesPool.filter((e) => e.exactMatch);
  const finalClosed = (closedExact.length > 0 ? closedExact : closedMatchesPool).map((e) => ({
    id: e.rawRow.id,
    name: e.rawRow.name,
    cuisine: e.rawRow.cuisine,
    city: e.rawRow.city,
    is_open: false as const,
  }));

  return {
    city: authUser.city,
    exact_match: useExact,
    total_count: sorted.length,
    open_count_in_results: sliced.filter((r) => r.is_open).length,
    restaurants: sliced,
    closed_matches: finalClosed,
  };
}

export async function getMenu(
  authUser: AuthUser,
  input: GetMenuInput
): Promise<GetMenuData> {
  const restaurantId = input.restaurant_id.trim();
  if (!restaurantId) {
    throw new DomainError("INVALID_ARGUMENT", "restaurant_id is required.");
  }

  const rows = await withDbReadRetry(() =>
    getDb().select().from(restaurants).where(eq(restaurants.id, restaurantId)).limit(1)
  );
  const rest = rows[0];
  if (!rest) {
    throw new DomainError("NOT_FOUND", `Restaurant '${restaurantId}' was not found.`);
  }
  if (rest.city !== authUser.city) {
    throw new DomainError(
      "CITY_MISMATCH",
      `Restaurant '${rest.id}' is in ${rest.city}, which does not match your configured city (${authUser.city}).`,
      { details: { restaurant_id: rest.id, restaurant_city: rest.city, user_city: authUser.city } }
    );
  }

  const restDishes = await withDbReadRetry(() =>
    getDb().select().from(dishes).where(eq(dishes.restaurantId, rest.id))
  );

  const includeUnavailable = input.include_unavailable ?? false;
  const safeOnly = input.safe_only ?? false;

  const distanceKm = computeDistanceKm(rest.lat, rest.lng, authUser.lat, authUser.lng);
  const travelMinutes = computeTravelMinutes(distanceKm);
  const deliveryFeePaise = deliveryFeePaiseForDistance(distanceKm);

  const visibleDishes = restDishes.filter((d) => includeUnavailable || d.isAvailable);

  const items = visibleDishes
    .map((d) => {
      const dietOk = isDietAllowed(authUser.diet as DietType, d);
      const allergenConflicts = getAllergenConflicts(authUser.allergens, d);
      const allowedForUser = dietOk && allergenConflicts.length === 0;
      return {
        id: d.id,
        name: d.name,
        price_inr: paiseToInr(d.pricePaise),
        estimated_total_inr: paiseToInr(
          computeSingleDishEstimatedTotalPaise(d.pricePaise, deliveryFeePaise)
        ),
        veg_type: d.vegType,
        jain_friendly: d.jainFriendly,
        spice_level: d.spiceLevel,
        allergens: [...d.allergens],
        prep_minutes: d.prepMinutes,
        eta_minutes: computeSingleDishEta(d.prepMinutes, travelMinutes),
        rating: Number(d.rating),
        is_available: d.isAvailable,
        safety: {
          allowed_for_user: allowedForUser,
          diet_ok: dietOk,
          allergen_conflicts: allergenConflicts,
        },
      };
    })
    .filter((item) => !safeOnly || item.safety.allowed_for_user)
    .sort((a, b) => b.rating - a.rating || a.price_inr - b.price_inr || a.id.localeCompare(b.id));

  const etaMinutes = computeRestaurantEta(
    visibleDishes.map((d) => d.prepMinutes),
    travelMinutes
  );

  return {
    restaurant: {
      id: rest.id,
      name: rest.name,
      city: rest.city,
      cuisine: rest.cuisine,
      description: rest.description,
      is_open: rest.isOpen,
      open_hours: rest.openHours,
      rating: Number(rest.rating),
      distance_km: distanceKm,
      eta_minutes: etaMinutes,
      delivery_fee_inr: paiseToInr(deliveryFeePaise),
      min_order_inr: 0,
    },
    items,
  };
}
