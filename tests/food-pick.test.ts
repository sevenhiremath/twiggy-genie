import { describe, expect, it } from "vitest";
import { choose, limitsIn, merge, search, understand, why, type Food } from "@/lib/food/pick";

const food = (id: string, base: string, more: Partial<Food> = {}): Food => ({
  id, base, name: base, restaurantId: "R1", place: "Test Place", serves: "North Indian", also: [], rating: 4,
  km: 2, minutes: 25, price: 200, delivery: 12, toPay: 222.6, vegType: "veg", jain: false, spice: 1, allergens: [], ...more,
});
const MENU = [
  food("a", "Butter Chicken", { vegType: "nonveg", rating: 4.9, allergens: ["dairy"] }),
  food("b", "Dal Makhani", { rating: 4.5, allergens: ["dairy"] }),
  food("c", "Bhel Puri", { serves: "Street Food", delivery: 12, toPay: 110, spice: 4 }),
  food("d", "Gulab Jamun", { serves: "Desserts", rating: 4.8 }),
  food("e", "Peanut Chikki", { serves: "Desserts", rating: 5, allergens: ["peanut"] }),
];

describe("picking one dish", () => {
  it("never breaks a diet or an allergy, even when nothing else is left", () => {
    expect(choose(MENU, { type: "meal", diet: "veg" })?.base).toBe("Dal Makhani");
    expect(choose(MENU, { type: "meal", diet: "veg", allergens: ["dairy"] })).toBeNull();
    expect(choose(MENU, { type: "sweet", allergens: ["peanut"] })?.base).toBe("Gulab Jamun");
    for (let i = 0; i < 30; i++) expect(choose(MENU, { surprise: true, diet: "veg" }, [], () => true)?.vegType).toBe("veg");
  });

  it("counts delivery and tax in the price, and says so when it goes over", () => {
    expect(choose(MENU, { maxToPay: 150 })?.base).toBe("Bhel Puri");
    // The better one is ₹140 on the menu but ₹165 to pay, so it doesn't count as under ₹150.
    const close = [food("p", "Poha", { price: 140, toPay: 165, rating: 5 }), food("q", "Upma", { price: 120, toPay: 144, rating: 3 })];
    expect(choose(close, { maxToPay: 150 })?.id).toBe("q");
    const over = choose(MENU, { type: "sweet", maxToPay: 210, allergens: ["peanut"] })!;
    expect(why(over, { type: "sweet", maxToPay: 210 })).toContain("it comes to ₹222.60 with delivery and tax");
  });

  it("shows a different dish each time, then starts over", () => {
    const first = choose(MENU, { type: "sweet" })!;
    const second = choose(MENU, { type: "sweet" }, [first.id])!;
    expect(second.base).not.toBe(first.base);
    expect(choose(MENU, { type: "sweet" }, [first.id, second.id])?.id).toBe(first.id);
  });
});

describe("searching", () => {
  it("keeps dishes apart from restaurants with the same word in their name", () => {
    const menu = [food("x", "Gulab Jamun", { serves: "Desserts", place: "Biryani Express" }), food("y", "Egg Biryani", { place: "Tadka Cafe" })];
    expect(search(menu, "biryani").map((f) => f.id)).toEqual(["y"]);
    expect(search(menu, "express")).toEqual([]);
    expect(search(menu, "express", "place").map((f) => f.id)).toEqual(["x"]);
    // A dish we don't have is remembered, so the app can say it isn't there.
    expect(understand("I want momos please", menu).words).toBe("momos");
    expect(choose(menu, { words: "momos" })).toBeNull();
  });
});

describe("reading what someone typed", () => {
  it("understands taste, price, time and dish names without the AI", () => {
    expect(understand("something spicy under 200", MENU)).toMatchObject({ heat: "spicy", maxToPay: 200 });
    expect(understand("not too spicy, veg, 30 min", MENU)).toMatchObject({ heat: "mild", diet: "veg", maxMinutes: 30 });
    expect(understand("I want dal makhani", MENU).words).toBe("makhani");
    expect(understand("sweet, no peanuts", MENU)).toMatchObject({ type: "sweet", allergens: ["peanut"] });
    expect(understand("sweet, no peanuts", MENU).words).toBeUndefined();
  });

  it("keeps earlier diet and allergies when they ask for something else", () => {
    const before = { diet: "veg" as const, allergens: ["peanut"], type: "meal" as const };
    const after = merge(before, { diet: "nonveg", words: "chikki" });
    expect(after).toMatchObject({ diet: "veg", allergens: ["peanut"], words: "chikki" });
    expect(after.type).toBeUndefined();
    expect(choose(MENU, after)).toBeNull();
  });

  it("holds written limits even if the AI misses them", () => {
    expect(merge({ type: "sweet" }, limitsIn("dessert under 250 without peanuts"))).toMatchObject({ maxToPay: 250, allergens: ["peanut"] });
  });
});
