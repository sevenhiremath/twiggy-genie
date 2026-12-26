import { describe, expect, it } from "vitest";
import { applySpice, wantsSpicy } from "@/lib/agent/limits";

describe("spicy requests are enforced in code", () => {
  it("recognises English and Hinglish requests", () => {
    expect(wantsSpicy("order something spicy under 300, no peanuts")).toBe(true);
    expect(wantsSpicy("kuch teekha dikhao")).toBe(true);
    expect(wantsSpicy("no peanuts, spicy please")).toBe(true);
  });

  it("ignores requests for less spice", () => {
    for (const text of [
      "swap the paneer for something less spicy", "not too spicy", "kam teekha",
      "I don't want spicy food", "teekha nahi chahiye", "a dessert under 150",
    ]) expect(wantsSpicy(text), text).toBe(false);
  });

  it("raises a low model-chosen minimum and drops a conflicting maximum", () => {
    expect(applySpice("something spicy", { min_spice_level: 2, max_spice_level: 2 }))
      .toEqual({ min_spice_level: 3, max_spice_level: undefined });
    expect(applySpice("something spicy", {})).toMatchObject({ min_spice_level: 3 });
    expect(applySpice("something spicy", { min_spice_level: 4 })).toMatchObject({ min_spice_level: 4 });
    const args = { min_spice_level: 1 };
    expect(applySpice("less spicy", args)).toBe(args);
  });
});
