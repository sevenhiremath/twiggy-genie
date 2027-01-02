import { beforeEach, describe, expect, it, vi } from "vitest";
import { browse, type Filters } from "@/lib/food/browse";
import { hearByRules, withLimits, type Heard } from "@/lib/food/heard";
import type { Food } from "@/lib/food/pick";

const ai = vi.hoisted(() => ({ generateObject: vi.fn() }));
vi.mock("ai", async (real) => ({ ...(await real<typeof import("ai")>()), ...ai }));
vi.mock("@/lib/agent/model", () => ({ chatProviders: () => [{ provider: "one", model: {} }, { provider: "two", model: {} }] }));
import { searchAi } from "@/lib/food/ask-ai";

const food = (id: string, base: string, more: Partial<Food> = {}): Food => ({
  id, base, name: base, restaurantId: "R1", place: "Test Place", serves: "North Indian", also: [], rating: 4,
  km: 2, minutes: 25, price: 100, delivery: 12, toPay: 117, vegType: "veg", jain: false, spice: 1, allergens: [], ...more,
});
const MENU = [
  food("a", "Butter Chicken", { vegType: "nonveg", allergens: ["dairy"], toPay: 200 }),
  food("b", "Dal Makhani", { allergens: ["dairy"] }),
  food("c", "Idli Sambar", { serves: "South Indian", toPay: 70, minutes: 20 }),
  food("d", "Idli Sambar", { serves: "South Indian", toPay: 60, minutes: 40, km: 1, place: "Biryani Express" }),
  food("e", "Lemon Rice", { serves: "South Indian", toPay: 90 }),
  food("f", "Pani Puri", { serves: "Street Food", spice: 4, toPay: 50 }),
];
const look = (q: string, heard?: Heard, more: Partial<Filters> = {}) =>
  browse(MENU, { q, price: "", min: "", stars: "", veg: false, sort: "", ...more, heard });
const ids = (...args: Parameters<typeof look>) => look(...args).all.map((d) => d.id);

describe("a search the AI has read", () => {
  it("finds dishes by meaning, and shows every place for a few dishes", () => {
    expect(ids("something light")).toEqual([]);
    expect(ids("something light", { dishes: ["Idli Sambar"], wants: {} })).toEqual(["c", "d"]);
    expect(ids("something light", { dishes: ["Idli Sambar"], wants: {}, sort: "km" })).toEqual(["d", "c"]);
    // Dishes close to a missing one show once each.
    expect(ids("upma", { dishes: ["Idli Sambar"], wants: {}, missing: "upma" })).toEqual(["c"]);
    expect(ids("anything", { dishes: ["Idli Sambar", "Lemon Rice", "Pani Puri", "Dal Makhani"], wants: {} })).toEqual(["b", "c", "e", "f"]);
  });

  it("never breaks a typed diet or allergy, even if the AI does", () => {
    const wrong: Heard = { dishes: ["Butter Chicken", "Dal Makhani", "Idli Sambar"], wants: {} };
    expect(ids("veg dinner", withLimits("veg dinner", wrong))).toEqual(["b", "c", "d"]);
    expect(ids("dinner without dairy", withLimits("dinner without dairy", wrong))).toEqual(["c", "d"]);
  });

  it("keeps the price with delivery and tax, and says when nothing fits", () => {
    const heard: Heard = { dishes: ["Idli Sambar", "Lemon Rice"], wants: {} };
    expect(look("light under 65", withLimits("light under 65", heard))).toMatchObject({ close: false, all: [{ id: "d" }] });
    expect(look("light under 20", withLimits("light under 20", heard)).close).toBe(true);
  });

  it("keeps dishes and restaurants whose name was typed", () => {
    expect(ids("idli", { dishes: ["Lemon Rice"], wants: {} })).toEqual(["c", "d", "e"]);
    expect(ids("idli", { dishes: [], wants: {} })).toEqual(["c", "d"]);
    expect(look("biryani express", { dishes: ["Lemon Rice"], wants: {} })).toMatchObject({ onlyPlaces: true, all: [{ id: "d" }] });
    // One word is about food first, then about a restaurant.
    expect(ids("biryani", { dishes: ["Lemon Rice"], wants: {} })).toEqual(["e"]);
    expect(ids("biryani", { dishes: [], wants: {} })).toEqual(["d"]);
  });

  it("still reads simple searches when the AI is off", () => {
    const heard = hearByRules("something spicy under 60", MENU);
    expect(heard.byRules).toBe(true);
    expect(ids("something spicy under 60", heard)).toEqual(["f"]);
    expect(hearByRules("asdf qwer", MENU).dishes).toEqual([]);
  });

  it("lists every dish for menu, list foods, or everything even when AI is off", () => {
    const menuHeard = hearByRules("menu", MENU);
    expect(menuHeard.dishes).toEqual(["Butter Chicken", "Dal Makhani", "Idli Sambar", "Lemon Rice", "Pani Puri"]);
    expect(hearByRules("list foods", MENU).dishes).toEqual(menuHeard.dishes);
    expect(hearByRules("everything", MENU).dishes).toEqual(menuHeard.dishes);
    const vegList = hearByRules("list veg foods", MENU);
    expect(ids("list veg foods", withLimits("list veg foods", vegList))).toEqual(["b", "c", "e", "f"]);
  });
});

describe("asking the AI", () => {
  const blank = { diet: null, maxToPay: null, maxMinutes: null, heat: null, allergens: [], sort: null, missing: null };
  beforeEach(() => { ai.generateObject.mockReset(); vi.spyOn(console, "error").mockImplementation(() => {}); });

  it("gives it this person's menu and drops dishes it made up", async () => {
    ai.generateObject.mockResolvedValue({ object: { ...blank, dishes: ["Lemon Rice", "Moon Cheese"], missing: "biryani" } });
    expect(await searchAi("biryani", MENU)).toEqual({ dishes: ["Lemon Rice"], wants: {}, missing: "biryani", sort: undefined });
    expect(ai.generateObject.mock.calls[0][0].system).toContain("South Indian: Idli Sambar, Lemon Rice");
    expect(ai.generateObject.mock.calls[0][0].system).toContain("Spicy: Pani Puri\n");
    expect(ai.generateObject.mock.calls[0][0].system).toContain("menu, a list, or everything");
  });

  it("tries the next AI, then gives up without an error", async () => {
    ai.generateObject.mockRejectedValueOnce(new Error("down")).mockResolvedValueOnce({ object: { ...blank, dishes: ["Pani Puri"] } });
    expect((await searchAi("spicy", MENU))?.dishes).toEqual(["Pani Puri"]);
    ai.generateObject.mockRejectedValue(new Error("down"));
    expect(await searchAi("spicy", MENU)).toBeNull();
  });
});
