import type { DietType } from "@/db/schema";

export const CANONICAL_CITIES = [
  "Bengaluru",
  "Chennai",
  "Delhi",
  "Hyderabad",
  "Mumbai",
  "Pune",
] as const;

export type CanonicalCity = (typeof CANONICAL_CITIES)[number];

export const CITY_CENTROIDS: Record<CanonicalCity, { lat: number; lng: number }> = {
  Bengaluru: { lat: 12.96801, lng: 77.5871 },
  Chennai: { lat: 13.06893, lng: 80.27467 },
  Delhi: { lat: 28.62248, lng: 77.21457 },
  Hyderabad: { lat: 17.38923, lng: 78.48036 },
  Mumbai: { lat: 19.05897, lng: 72.87822 },
  Pune: { lat: 18.51159, lng: 73.87447 },
};

export const CITY_ALIASES: Record<string, CanonicalCity> = {
  bengaluru: "Bengaluru",
  bangalore: "Bengaluru",
  chennai: "Chennai",
  madras: "Chennai",
  delhi: "Delhi",
  "new delhi": "Delhi",
  "delhi ncr": "Delhi",
  ncr: "Delhi",
  hyderabad: "Hyderabad",
  mumbai: "Mumbai",
  bombay: "Mumbai",
  pune: "Pune",
};

export const CANONICAL_DIETS: readonly DietType[] = [
  "veg",
  "jain",
  "eggetarian",
  "nonveg",
] as const;

export const DIET_ALIASES: Record<string, DietType> = {
  veg: "veg",
  vegetarian: "veg",
  jain: "jain",
  eggetarian: "eggetarian",
  egg: "eggetarian",
  nonveg: "nonveg",
  "non-veg": "nonveg",
  non_veg: "nonveg",
  "non veg": "nonveg",
};

export const ALLERGEN_SYNONYMS: Record<string, string[]> = {
  peanut: [
    "peanut",
    "peanuts",
    "groundnut",
    "groundnuts",
    "moongfali",
    "mungfali",
    "singdana",
  ],
  dairy: [
    "dairy",
    "milk",
    "lactose",
    "ghee",
    "paneer",
    "butter",
    "cheese",
    "cream",
    "curd",
    "yogurt",
    "yoghurt",
    "doodh",
    "dahi",
    "makkhan",
    "malai",
    "khoya",
    "mawa",
    "rabri",
    "lassi",
  ],
  gluten: ["gluten", "wheat", "maida", "atta", "gehu"],
  tree_nut: [
    "tree_nut",
    "tree nut",
    "tree-nut",
    "tree nuts",
    "tree-nuts",
    "treenut",
    "treenuts",
    "nuts",
    "nut",
    "cashew",
    "cashews",
    "kaju",
    "almond",
    "almonds",
    "badam",
    "pistachio",
    "pistachios",
    "pista",
    "walnut",
    "walnuts",
    "akhrot",
    "hazelnut",
    "hazelnuts",
    "pecan",
    "macadamia",
  ],
  soy: [
    "soy",
    "soya",
    "soybean",
    "soybeans",
    "tofu",
    "edamame",
    "tempeh",
    "miso",
    "tamari",
  ],
  shellfish: [
    "shellfish",
    "prawn",
    "prawns",
    "shrimp",
    "shrimps",
    "crab",
    "crabs",
    "lobster",
    "lobsters",
    "jhinga",
    "mussel",
    "mussels",
    "oyster",
    "oysters",
    "clam",
    "clams",
    "scallop",
    "scallops",
  ],
  egg: ["egg", "eggs", "omelette", "omelet", "anda", "ande", "bhurji"],
};

// The words people see for each diet and allergy.
export const DIET_NAMES: Record<DietType, string> = { veg: "Veg", jain: "Jain", eggetarian: "Veg and egg", nonveg: "Everything" };
export const ALLERGEN_NAMES: Record<string, string> = { peanut: "Peanut", dairy: "Dairy", gluten: "Gluten", egg: "Egg", soy: "Soy", shellfish: "Shellfish", tree_nut: "Tree nuts" };

const SYNONYM_TO_CANONICAL_ALLERGEN = new Map<string, string>();
for (const [canonical, synonyms] of Object.entries(ALLERGEN_SYNONYMS)) {
  SYNONYM_TO_CANONICAL_ALLERGEN.set(canonical, canonical);
  for (const synonym of synonyms) {
    SYNONYM_TO_CANONICAL_ALLERGEN.set(synonym.toLowerCase(), canonical);
  }
}

export function normalizeCity(raw: string): CanonicalCity | null {
  const key = raw.trim().toLowerCase().replace(/\s+/g, " ");
  return CITY_ALIASES[key] ?? null;
}

export function normalizeDiet(raw: string): DietType | null {
  const key = raw.trim().toLowerCase().replace(/\s+/g, " ");
  return DIET_ALIASES[key] ?? null;
}

export function normalizeAllergenToken(raw: string): string {
  const cleaned = raw.trim().toLowerCase().replace(/\s+/g, " ");
  return SYNONYM_TO_CANONICAL_ALLERGEN.get(cleaned) ?? cleaned;
}

export function normalizeAllergens(values: string[]): string[] {
  const out = new Set<string>();
  for (const value of values) {
    const token = normalizeAllergenToken(value);
    if (token.length > 0) {
      out.add(token);
    }
  }
  return [...out];
}

// Fee, Tax, ETA & Threshold Constants
export const DELIVERY_FEE_TIERS_PAISE = {
  NEAR_MAX_KM: 4,
  NEAR_PAISE: 1200,
  MID_MAX_KM: 8,
  MID_PAISE: 1800,
  FAR_PAISE: 2500,
} as const;

export const GST_RATE = 0.05;
export const HIGH_VALUE_ORDER_THRESHOLD_PAISE = 200_000; // ₹2,000.00 strictly
export const CONFIRMATION_TTL_MS = 10 * 60 * 1000; // 10 minutes
export const EVAL_TOKEN_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
export const PERSONAL_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
export const EVAL_USER_RETENTION_HOURS = 48;
export const MAX_CART_ITEM_QTY = 20;
export const MIN_TRAVEL_MINUTES = 5;
export const MINUTES_PER_KM = 2.5;

// Deterministic order simulator offsets from placed_at (in seconds)
export const ORDER_SIMULATOR_OFFSETS_SEC = {
  ACCEPTED: 10,
  PREPARING: 25,
  OUT_FOR_DELIVERY: 90,
  DELIVERED: 135,
} as const;

// Seeded Demo Credentials
export const DEMO_USER_EMAIL = "demo@twiggy.app";
export const DEMO_USER_PASSWORD = "DemoPass123!";
export const DEMO_USER_NAME = "Demo Diner";
export const DEMO_USER_CITY: CanonicalCity = "Bengaluru";
export const DEMO_USER_BUDGET_PAISE = 300_000; // ₹3,000.00

// Auth Cookie
export const SESSION_COOKIE_NAME = "twiggy_session";
export const SESSION_COOKIE_MAX_AGE_SEC = 7 * 24 * 60 * 60;
