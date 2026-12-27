import { expect, it } from "vitest";
import { compactLlmToolPayload } from "@/lib/agent/tool-payload";

it("keeps every safe dish visible to the model when a menu is shortened", () => {
  const items = Array.from({ length: 25 }, (_, i) => ({
    id: `D${i}`, name: `Dish ${i}`, price_inr: 100, estimated_total_inr: 117, veg_type: "veg",
    jain_friendly: false, spice_level: i === 20 ? 5 : 1, rating: 4, eta_minutes: 20, allergens: [],
    safety: { allowed_for_user: i !== 24 },
  }));
  const out = compactLlmToolPayload("get_menu", { ok: true, data: { items } }) as {
    data: { items: unknown[]; more_safe_items: string[] };
  };
  expect(out.data.items).toHaveLength(9);
  expect(out.data.more_safe_items).toHaveLength(16);
  expect(out.data.more_safe_items.find((line) => line.startsWith("D20 "))).toContain("spice 5");
  expect(out.data.more_safe_items.some((line) => line.startsWith("D24 "))).toBe(false);
});
