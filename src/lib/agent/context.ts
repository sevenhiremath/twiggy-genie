import type { AuthUser } from "@/lib/auth/session";
import type { PreferenceMemory } from "@/lib/commerce/memory";
import { CITY_CENTROIDS, type CanonicalCity } from "@/lib/constants";
import { paiseToInr } from "@/lib/guardrails/pricing";

export type MealSlotKey =
  | "breakfast"
  | "lunch"
  | "evening_snacks"
  | "dinner"
  | "late_night";

export interface IstMealSlot {
  slot: MealSlotKey;
  label: string;
  istHour: number;
  istTimeLabel: string;
  lateNightActive: boolean;
  hint: string;
}

export type WeatherConditionKey =
  | "clear"
  | "cloudy"
  | "foggy"
  | "rainy"
  | "snowy"
  | "stormy"
  | "unavailable";

export interface CityWeather {
  city: string;
  temperature_c: number | null;
  weather_code: number | null;
  condition: WeatherConditionKey;
  label: string;
  source: "open-meteo" | "fallback";
  cached: boolean;
  fetched_at: string;
}

export interface SuggestionChip {
  id: string;
  label: string;
  prompt: string;
  category: "usual" | "time" | "weather" | "late_night" | "hinglish" | "quick";
}

const WEATHER_CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes
const WEATHER_FETCH_TIMEOUT_MS = 2_000;

interface WeatherCacheEntry {
  expiresAt: number;
  data: CityWeather;
}

const weatherCache = new Map<string, WeatherCacheEntry>();

export function clearWeatherCacheForTests(): void {
  weatherCache.clear();
}

export function describeWeatherCode(code: number | null): {
  condition: WeatherConditionKey;
  label: string;
} {
  if (code === null || !Number.isFinite(code)) {
    return { condition: "unavailable", label: "IST Time Pick" };
  }
  if (code === 0) return { condition: "clear", label: "Clear" };
  if (code >= 1 && code <= 3) return { condition: "cloudy", label: "Partly Cloudy" };
  if (code === 45 || code === 48) return { condition: "foggy", label: "Foggy" };
  if (code >= 51 && code <= 57) return { condition: "rainy", label: "Drizzle" };
  if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) {
    return { condition: "rainy", label: "Rainy" };
  }
  if ((code >= 71 && code <= 77) || (code >= 85 && code <= 86)) {
    return { condition: "snowy", label: "Cold" };
  }
  if (code >= 95 && code <= 99) return { condition: "stormy", label: "Thunderstorm" };
  return { condition: "cloudy", label: "Mild" };
}

export async function getCityWeather(
  city: string,
  options?: { fetchImpl?: typeof fetch; nowMs?: number }
): Promise<CityWeather> {
  const nowMs = options?.nowMs ?? Date.now();
  const cacheKey = city.trim().toLowerCase();
  const cached = weatherCache.get(cacheKey);
  if (cached && cached.expiresAt > nowMs) {
    return { ...cached.data, cached: true };
  }

  const coords =
    CITY_CENTROIDS[city as CanonicalCity] ?? CITY_CENTROIDS.Bengaluru;
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${coords.lat}&longitude=${coords.lng}&current=temperature_2m,weather_code`;
  const fetchFn = options?.fetchImpl ?? fetch;

  try {
    const res = await fetchFn(url, {
      signal: AbortSignal.timeout(WEATHER_FETCH_TIMEOUT_MS),
      cache: "no-store",
    });
    if (!res.ok) {
      throw new Error(`Open-Meteo HTTP ${res.status}`);
    }
    const payload = (await res.json()) as {
      current?: { temperature_2m?: unknown; weather_code?: unknown };
    };
    const temp =
      typeof payload.current?.temperature_2m === "number" &&
      Number.isFinite(payload.current.temperature_2m)
        ? Math.round(payload.current.temperature_2m * 10) / 10
        : null;
    const code =
      typeof payload.current?.weather_code === "number" &&
      Number.isFinite(payload.current.weather_code)
        ? Math.round(payload.current.weather_code)
        : null;
    const desc = describeWeatherCode(code);

    const data: CityWeather = {
      city,
      temperature_c: temp,
      weather_code: code,
      condition: desc.condition,
      label: temp !== null ? `${temp}°C · ${desc.label}` : desc.label,
      source: "open-meteo",
      cached: false,
      fetched_at: new Date(nowMs).toISOString(),
    };
    weatherCache.set(cacheKey, {
      expiresAt: nowMs + WEATHER_CACHE_TTL_MS,
      data,
    });
    return data;
  } catch {
    const fallback: CityWeather = {
      city,
      temperature_c: null,
      weather_code: null,
      condition: "unavailable",
      label: "IST Time Pick",
      source: "fallback",
      cached: false,
      fetched_at: new Date(nowMs).toISOString(),
    };
    return fallback;
  }
}

export function buildSuggestionChips(params: {
  city: string;
  diet: AuthUser["diet"];
  defaultBudgetPaise: number | null;
  mealSlot: IstMealSlot;
  weather: CityWeather;
  memory: PreferenceMemory;
  languageMode: "auto" | "en" | "hinglish";
  lateNightCityNames: string[];
}): SuggestionChip[] {
  const {
    city,
    diet,
    defaultBudgetPaise,
    mealSlot,
    weather,
    memory,
    languageMode,
    lateNightCityNames,
  } = params;

  const isHinglish = languageMode === "hinglish";
  const maxChipBudget = defaultBudgetPaise
    ? Math.min(350, Math.max(150, Math.round(paiseToInr(defaultBudgetPaise))))
    : 350;
  const dietWord =
    diet === "jain" ? "jain " : diet === "veg" ? "veg " : diet === "eggetarian" ? "egg " : "";
  const chips: SuggestionChip[] = [];

  // 1. G2 usual dish chip (when available)
  if (memory.usual) {
    chips.push({
      id: "usual",
      label: isHinglish ? "Mera usual order" : "Order my usual",
      prompt: `Order my usual: ${memory.usual.dish_name} from ${memory.usual.restaurant_name}`,
      category: "usual",
    });
  }

  // 2. Late-night or IST meal-slot chip
  if (mealSlot.lateNightActive) {
    if (lateNightCityNames.length > 0) {
      const sample = lateNightCityNames[0];
      chips.push({
        id: "late_night",
        label: isHinglish ? "Late-night open spot" : "Late-night open pick",
        prompt: isHinglish
          ? `${sample} se late night ${dietWord}kuch mild under ${maxChipBudget} suggest karo`
          : `Find something ${dietWord}from ${sample} (open till 2 AM) under ₹${maxChipBudget}`,
        category: "late_night",
      });
    } else {
      chips.push({
        id: "late_night",
        label: isHinglish ? "Late-night quick bite" : "Late-night quick bite",
        prompt: isHinglish
          ? `Raat ke liye quick ${dietWord}khana under ${maxChipBudget} suggest karo`
          : `Find a quick late-night ${dietWord}meal under ₹${maxChipBudget}`,
        category: "late_night",
      });
    }
  } else if (mealSlot.slot === "breakfast") {
    chips.push({
      id: "meal_slot",
      label: isHinglish ? "Halka breakfast" : "Light breakfast",
      prompt: isHinglish
        ? `Subah ke liye halka ${dietWord}South Indian breakfast under ${maxChipBudget} dikhao`
        : `Find a light ${dietWord}South Indian breakfast under ₹${maxChipBudget}`,
      category: "time",
    });
  } else if (mealSlot.slot === "lunch") {
    chips.push({
      id: "meal_slot",
      label: isHinglish ? "Quick lunch" : "Quick lunch",
      prompt: isHinglish
        ? `Lunch ke liye ${dietWord}North Indian under ${maxChipBudget} suggest karo`
        : `Get me a quick ${dietWord}lunch under ₹${maxChipBudget}`,
      category: "time",
    });
  } else if (mealSlot.slot === "evening_snacks") {
    chips.push({
      id: "meal_slot",
      label: isHinglish ? "Shaam ke snacks" : "Evening snacks",
      prompt: isHinglish
        ? `Shaam ke liye ${dietWord}street food snacks under ${Math.min(250, maxChipBudget)} dikhao`
        : `Find ${dietWord}street food snacks under ₹${Math.min(250, maxChipBudget)}`,
      category: "time",
    });
  } else {
    const canSuggestBiryani = city !== "Pune" && diet !== "jain";
    chips.push({
      id: "meal_slot",
      label: isHinglish ? "Dinner special" : "Dinner pick",
      prompt: canSuggestBiryani
        ? isHinglish
          ? `Dinner ke liye teekha ${dietWord}biryani under ${maxChipBudget} suggest karo`
          : `Find spicy ${dietWord}biryani for dinner under ₹${maxChipBudget}`
        : isHinglish
          ? `Dinner ke liye ${dietWord}North Indian under ${maxChipBudget} suggest karo`
          : `Find a ${dietWord}North Indian dinner under ₹${maxChipBudget}`,
      category: "time",
    });
  }

  // 3. Weather-aware chip (safe fallback when Open-Meteo is unavailable)
  const canSuggestDessert = city !== "Mumbai";
  if (weather.condition === "rainy" || weather.condition === "stormy") {
    chips.push({
      id: "weather",
      label: isHinglish ? "Baarish special teekha" : "Rainy-day spicy bite",
      prompt: isHinglish
        ? `Baarish mein kuch garam aur teekha ${dietWord}under ${maxChipBudget} mangwao`
        : `Order something warm and spicy ${dietWord}under ₹${maxChipBudget}`,
      category: "weather",
    });
  } else if (
    weather.temperature_c !== null &&
    weather.temperature_c >= 32 &&
    canSuggestDessert
  ) {
    chips.push({
      id: "weather",
      label: isHinglish ? "Garmi mein meetha" : "Cool sweet treat",
      prompt: isHinglish
        ? `Garmi mein kuch meetha dessert under ${Math.min(200, maxChipBudget)} suggest karo`
        : `Find a light dessert under ₹${Math.min(200, maxChipBudget)}`,
      category: "weather",
    });
  } else if (weather.temperature_c !== null && weather.temperature_c <= 22) {
    chips.push({
      id: "weather",
      label: isHinglish ? "Thand mein garam" : "Cozy warm meal",
      prompt: isHinglish
        ? `Thand mein garam ${dietWord}North Indian under ${maxChipBudget} suggest karo`
        : `Find a warm ${dietWord}North Indian meal under ₹${maxChipBudget}`,
      category: "weather",
    });
  } else {
    chips.push({
      id: "hinglish",
      label: isHinglish ? "Kam teekha option" : "Mild & quick",
      prompt: isHinglish
        ? `Kuch kam teekha ${dietWord}aur quick order suggest karo`
        : `Something mild ${dietWord}under ₹${maxChipBudget}`,
      category: isHinglish ? "hinglish" : "quick",
    });
  }

  // 4. Fill remaining slots up to exactly 4 chips
  const extras: SuggestionChip[] = [
    {
      id: "two_people",
      label: isHinglish ? "Do logon ke liye" : "Meal for two",
      prompt: isHinglish
        ? `Do logon ke liye kam teekha ${dietWord}meal under ${maxChipBudget * 2} suggest karo`
        : `Find a mild ${dietWord}meal for two under ₹${maxChipBudget * 2}`,
      category: "quick",
    },
    {
      id: "dessert",
      label: isHinglish ? "Kuch meetha" : "Something sweet",
      prompt: canSuggestDessert
        ? isHinglish
          ? `Kuch meetha under ${Math.min(200, maxChipBudget)} suggest karo`
          : `Find a dessert under ₹${Math.min(200, maxChipBudget)}`
        : isHinglish
          ? `Kuch halka ${dietWord}under ${maxChipBudget} suggest karo`
          : `Find something light ${dietWord}under ₹${maxChipBudget}`,
      category: "quick",
    },
    {
      id: "cart",
      label: isHinglish ? "Mera cart dikhao" : "Show my cart",
      prompt: "Show me my cart",
      category: "quick",
    },
  ];

  for (const extra of extras) {
    if (chips.length >= 4) break;
    if (!chips.some((c) => c.prompt === extra.prompt)) {
      chips.push(extra);
    }
  }

  return chips.slice(0, 4);
}

export function getIstMealSlot(now: Date = new Date()): IstMealSlot {
  const formatter = new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const parts = formatter.formatToParts(now);
  const hourPart = Number(parts.find((p) => p.type === "hour")?.value ?? "12");
  const minutePart = parts.find((p) => p.type === "minute")?.value ?? "00";
  const istHour = hourPart === 24 ? 0 : hourPart;
  const istTimeLabel = `${String(istHour).padStart(2, "0")}:${minutePart} IST`;

  if (istHour >= 6 && istHour < 11) {
    return {
      slot: "breakfast",
      label: "Breakfast",
      istHour,
      istTimeLabel,
      lateNightActive: false,
      hint: "Morning window (06:00-11:00 IST): light South Indian or Healthy breakfast options work well.",
    };
  }
  if (istHour >= 11 && istHour < 16) {
    return {
      slot: "lunch",
      label: "Lunch",
      istHour,
      istTimeLabel,
      lateNightActive: false,
      hint: "Midday window (11:00-16:00 IST): filling North Indian, South Indian, or Biryani meals.",
    };
  }
  if (istHour >= 16 && istHour < 19) {
    return {
      slot: "evening_snacks",
      label: "Evening Snacks",
      istHour,
      istTimeLabel,
      lateNightActive: false,
      hint: "Evening window (16:00-19:00 IST): Street Food, light bites, or Desserts.",
    };
  }
  if (istHour >= 19 && istHour < 23) {
    return {
      slot: "dinner",
      label: "Dinner",
      istHour,
      istTimeLabel,
      lateNightActive: false,
      hint: "Dinner window (19:00-23:00 IST): hearty curries, Chinese, Biryani, or Seafood.",
    };
  }
  return {
    slot: "late_night",
    label: "Late Night",
    istHour,
    istTimeLabel,
    lateNightActive: true,
    hint: "Late-night window (23:00-06:00 IST): highlight restaurants open late (18:00-02:00).",
  };
}

export function buildAgentContextSummary(
  authUser: AuthUser,
  memory: PreferenceMemory,
  now: Date = new Date()
): string {
  const meal = getIstMealSlot(now);
  const budgetText =
    authUser.defaultBudgetPaise === null
      ? "None set"
      : `₹${paiseToInr(authUser.defaultBudgetPaise)}`;
  const allergensText =
    authUser.allergens.length > 0 ? authUser.allergens.join(", ") : "None";

  const lines: string[] = [
    "USER PROFILE (authoritative — enforced in code on every tool call):",
    `- City: ${authUser.city}`,
    "- Omit delivery_address to use the saved address. The server displays it at checkout.",
    `- Diet: ${authUser.diet}`,
    `- Allergens: ${allergensText}`,
    `- Default Budget: ${budgetText}`,
    "",
    "TIME CONTEXT:",
    `- Current IST Time: ${meal.istTimeLabel} (${meal.label})`,
    `- Note: ${meal.hint}`,
  ];

  if (memory.total_non_cancelled_orders > 0) {
    lines.push("", "ORDER HISTORY MEMORY (non-cancelled orders):");
    lines.push(`- Past non-cancelled orders: ${memory.total_non_cancelled_orders}`);
    if (memory.average_spice_level !== null) {
      lines.push(`- Average spice preference: ${memory.average_spice_level}/5`);
    }
    if (memory.favorites.length > 0) {
      const top = memory.favorites
        .slice(0, 3)
        .map(
          (f) =>
            `${f.dish_name} (${f.dish_id}) from ${f.restaurant_name} (${f.restaurant_id}) x${f.total_quantity}`
        )
        .join("; ");
      lines.push(`- Favorite dishes: ${top}`);
    }
  }

  return lines.join("\n");
}
