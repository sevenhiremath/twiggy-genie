import { and, eq } from "drizzle-orm";
import { getDb, withDbReadRetry } from "@/db";
import { restaurants } from "@/db/schema";
import {
  buildSuggestionChips,
  getCityWeather,
  getIstMealSlot,
} from "@/lib/agent/context";
import type { LanguageMode } from "@/lib/agent/system-prompt";
import { requireAuthUser } from "@/lib/auth/session";
import { getUserPreferenceMemory } from "@/lib/commerce/memory";
import { errorResponse } from "@/lib/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function parseLanguageMode(raw: string | null): LanguageMode {
  if (raw === "en" || raw === "hinglish" || raw === "auto") {
    return raw;
  }
  return "auto";
}

export async function GET(req: Request) {
  let user;
  try {
    user = await requireAuthUser(req);
  } catch (err) {
    return errorResponse(err, { "Cache-Control": "no-store" });
  }

  try {
    const url = new URL(req.url);
    const languageMode = parseLanguageMode(url.searchParams.get("language_mode"));
    const mealSlot = getIstMealSlot();

    const [weather, memory, lateNightAll, lateNightInCity] = await Promise.all([
      getCityWeather(user.city),
      getUserPreferenceMemory(user.id),
      withDbReadRetry(() =>
        getDb()
          .select({ id: restaurants.id })
          .from(restaurants)
          .where(and(eq(restaurants.openHours, "18:00-02:00"), eq(restaurants.isOpen, true)))
      ),
      withDbReadRetry(() =>
        getDb()
          .select({
            id: restaurants.id,
            name: restaurants.name,
            cuisine: restaurants.cuisine,
            open_hours: restaurants.openHours,
            rating: restaurants.rating,
          })
          .from(restaurants)
          .where(
            and(
              eq(restaurants.city, user.city),
              eq(restaurants.openHours, "18:00-02:00"),
              eq(restaurants.isOpen, true)
            )
          )
      ),
    ]);

    const chips = buildSuggestionChips({
      city: user.city,
      diet: user.diet,
      defaultBudgetPaise: user.defaultBudgetPaise,
      mealSlot,
      weather,
      memory,
      languageMode,
      lateNightCityNames: lateNightInCity.map((r) => r.name),
    });

    return Response.json(
      {
        ok: true,
        data: {
          city: user.city,
          language_mode: languageMode,
          ist_time: mealSlot.istTimeLabel,
          meal_slot: mealSlot,
          weather,
          usual: memory.usual,
          usual_prompt: memory.usual_prompt,
          late_night: {
            active: mealSlot.lateNightActive,
            hours_window: "18:00-02:00",
            total_network_count: lateNightAll.length,
            city_restaurants: lateNightInCity,
          },
          chips,
        },
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    return errorResponse(err, { "Cache-Control": "no-store" });
  }
}
