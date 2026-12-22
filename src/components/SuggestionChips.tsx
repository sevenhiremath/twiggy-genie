"use client";

import { useEffect, useState } from "react";
import {
  Clock3, ArrowUpLeft, Soup, Leaf, Users, IceCreamBowl, History,
  Cloud,
  CloudFog,
  CloudLightning,
  CloudRain,
  MoonStar,
  Snowflake,
  Sun,
} from "lucide-react";
import type { LanguageMode } from "./types";

interface WeatherData {
  city: string;
  temperature_c: number | null;
  weather_code: number | null;
  condition: "clear" | "cloudy" | "foggy" | "rainy" | "snowy" | "stormy" | "unavailable";
  label: string;
  source: "open-meteo" | "fallback";
  cached: boolean;
}

interface MealSlotData {
  slot: "breakfast" | "lunch" | "evening_snacks" | "dinner" | "late_night";
  label: string;
  istTimeLabel: string;
  lateNightActive: boolean;
  hint: string;
}

export interface SuggestionChipItem {
  id: string;
  label: string;
  prompt: string;
  category: string;
}

interface SuggestionsResponse {
  ok: boolean;
  data?: {
    city: string;
    ist_time: string;
    meal_slot: MealSlotData;
    weather: WeatherData;
    late_night: {
      active: boolean;
      hours_window: string;
      total_network_count: number;
      city_restaurants: Array<{ id: string; name: string; cuisine: string; open_hours: string }>;
    };
    chips: SuggestionChipItem[];
  };
}

interface SuggestionChipsProps {
  languageMode: LanguageMode;
  onLanguageModeChange: (mode: LanguageMode) => void;
  fallbackMealSlotLabel: string;
  onSelectPrompt?: (prompt: string) => void;
  mode?: "controls" | "chips";
}

function WeatherIcon({ condition }: { condition: WeatherData["condition"] }) {
  switch (condition) {
    case "clear":
      return <Sun className="h-3 w-3 text-amber-500" />;
    case "cloudy":
      return <Cloud className="h-3 w-3 text-stone-500" />;
    case "foggy":
      return <CloudFog className="h-3 w-3 text-stone-500" />;
    case "rainy":
      return <CloudRain className="h-3 w-3 text-sky-600" />;
    case "snowy":
      return <Snowflake className="h-3 w-3 text-sky-500" />;
    case "stormy":
      return <CloudLightning className="h-3 w-3 text-indigo-600" />;
    default:
      return <Clock3 className="h-3 w-3 text-orange-600" />;
  }
}

const suggestionsCache = new Map<LanguageMode, NonNullable<SuggestionsResponse["data"]>>();

export function SuggestionChips({
  languageMode,
  onLanguageModeChange,
  fallbackMealSlotLabel,
  onSelectPrompt,
  mode = "chips",
}: SuggestionChipsProps) {
  const [payload, setPayload] = useState<SuggestionsResponse["data"] | null>(
    () => suggestionsCache.get(languageMode) ?? null
  );
  const [loading, setLoading] = useState(() => !suggestionsCache.has(languageMode));

  useEffect(() => {
    let cancelled = false;
    const cached = suggestionsCache.get(languageMode);
    if (cached) {
      setPayload(cached);
      setLoading(false);
    } else {
      setLoading(true);
    }
    const url = `/api/suggestions?language_mode=${encodeURIComponent(languageMode)}`;
    fetch(url, { cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) return null;
        return (await res.json()) as SuggestionsResponse;
      })
      .then((json) => {
        if (cancelled) return;
        if (json?.ok && json.data) {
          suggestionsCache.set(languageMode, json.data);
          setPayload(json.data);
        }
      })
      .catch(() => {
        // Keep graceful fallback UI on network error
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [languageMode]);

  const mealLabel = payload?.meal_slot.label ?? fallbackMealSlotLabel;
  const lateNightActive = payload?.late_night.active ?? false;
  const weather = payload?.weather ?? null;

  if (mode === "controls") {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <span
          className="inline-flex items-center gap-1 rounded-full border border-orange-200 bg-orange-50 px-2.5 py-0.5 text-[10px] font-semibold text-orange-700"
          title={payload?.meal_slot.hint ?? `${mealLabel} window`}
        >
          {lateNightActive ? (
            <MoonStar className="h-3 w-3 text-indigo-600" />
          ) : (
            <Clock3 className="h-3 w-3 text-orange-600" />
          )}
          <span>{mealLabel}</span>
          {payload?.ist_time && (
            <span className="text-orange-500 font-normal">· {payload.ist_time}</span>
          )}
        </span>

        {weather && weather.source === "open-meteo" && (
          <span
            className="inline-flex items-center gap-1 rounded-full border border-stone-200 bg-stone-50 px-2.5 py-0.5 text-[10px] font-medium text-stone-700"
            title={`Live Open-Meteo weather for ${weather.city}${weather.cached ? " (cached)" : ""}`}
          >
            <WeatherIcon condition={weather.condition} />
            <span>{weather.label}</span>
          </span>
        )}

        <div
          className="inline-flex rounded-xl bg-stone-100 p-0.5 text-[11px] font-medium"
          role="group"
          aria-label="Language mode"
        >
          {(
            [
              { id: "auto", label: "Auto" },
              { id: "en", label: "English" },
              { id: "hinglish", label: "Hinglish" },
            ] as Array<{ id: LanguageMode; label: string }>
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              aria-pressed={languageMode === opt.id}
              onClick={() => onLanguageModeChange(opt.id)}
              className={`rounded-lg px-2.5 py-1 transition-colors ${
                languageMode === opt.id
                  ? "bg-white text-stone-900 shadow-xs"
                  : "text-stone-500 hover:text-stone-800"
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>
    );
  }

  const chips = payload?.chips ?? [];
  return <div className="ideas" aria-busy={loading}>
    {chips.map(chip => {
      const Icon = chip.id === "two_people" ? Users : chip.id === "usual" ? History :
        chip.id === "dessert" ? IceCreamBowl : chip.id === "hinglish" ? Leaf : chip.id === "weather" ? Sun : Soup;
      return <button key={chip.id} title={chip.prompt} onClick={() => onSelectPrompt?.(chip.prompt)}>
        <Icon size={19}/><span>{chip.prompt}</span><ArrowUpLeft size={17}/>
      </button>;
    })}
  </div>;
}
