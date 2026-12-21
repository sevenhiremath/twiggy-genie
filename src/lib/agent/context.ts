import type { AuthUser } from "@/lib/auth/session";
import type { PreferenceMemory } from "@/lib/commerce/memory";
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
    `- Name: ${authUser.name}`,
    `- City: ${authUser.city}`,
    `- Default Delivery Address: ${authUser.address}`,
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
