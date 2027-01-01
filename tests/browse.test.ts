import { describe, expect, it } from "vitest";
import { browse, KINDS, kindPhoto, type Filters } from "@/lib/food/browse";
import { PHOTOS } from "@/lib/food/photos";
import type { Food } from "@/lib/food/pick";

const food = (id: string, base: string, more: Partial<Food> = {}): Food => ({
  id, base, name: base, restaurantId: "R1", place: "Test Place", serves: "North Indian", also: [], rating: 4,
  km: 2, minutes: 25, price: 100, delivery: 12, toPay: 117, vegType: "veg", jain: false, spice: 1, allergens: [], ...more,
});
// Best rated first, the way the app sends them.
const MENU = [
  food("a", "Butter Chicken", { vegType: "nonveg", rating: 4.9, km: 9, price: 130 }),
  food("b", "Dal Makhani", { rating: 4.5, km: 5 }),
  food("c", "Vada Pav", { serves: "Street Food", rating: 4.4, km: 4.1, price: 48 }),
  food("d", "Dal Makhani", { rating: 4.1, km: 1, place: "Near Place" }),
  food("e", "Gulab Jamun", { serves: "Desserts" }),
];
const kind = (id: string) => KINDS.find((k) => k.id === id)!;
const NONE: Filters = { q: "", kind: kind("meal"), price: "", min: "", stars: "", veg: false, sort: "" };
const ids = (f: Partial<Filters>) => browse(MENU, { ...NONE, ...f }).all.map((d) => d.id);

describe("the landing page list", () => {
  it("shows one kind, and each dish once from its best rated place", () => {
    expect(ids({})).toEqual(["a", "b"]);
    expect(ids({ kind: kind("snack") })).toEqual(["c"]);
    expect(ids({ kind: kind("sweet") })).toEqual(["e"]);
  });

  it("picks the closest place for each dish when sorted by distance", () => {
    expect(ids({ sort: "km" })).toEqual(["d", "a"]);
  });

  it("keeps what each quick pick promises", () => {
    expect(ids({ kind: kind("cheap") })).toEqual(["c"]);
    expect(ids({ kind: kind("near") })).toEqual(["d", "e", "c", "a"]);
    expect(ids({ kind: kind("near"), sort: "price" })[0]).toBe("c");
    expect(browse([food("slow", "Idli Sambar", { minutes: 31 }), food("fast", "Masala Dosa", { minutes: 30 })], { ...NONE, kind: kind("quick") }).all.map((d) => d.id)).toEqual(["fast"]);
    expect(ids({ kind: kind("chinese") })).toEqual([]);
    expect(ids({ kind: kind("all") })).toHaveLength(4);
  });

  it("searches every kind and every place, then falls back to restaurant names", () => {
    expect(ids({ q: "dal" })).toEqual(["b", "d"]);
    expect(ids({ q: "vada" })).toEqual(["c"]);
    expect(browse(MENU, { ...NONE, q: "near place" })).toMatchObject({ onlyPlaces: true, all: [{ id: "d" }] });
  });

  it("keeps the filters", () => {
    expect(ids({ veg: true })).toEqual(["b"]);
    expect(ids({ price: "125-99999" })).toEqual(["a"]);
    expect(ids({ stars: "4.5", sort: "km" })).toEqual(["b", "a"]);
  });

  it("only shows a photo of food this person can order", () => {
    expect(kindPhoto(MENU, kind("meal"))).toBe(PHOTOS["Butter Chicken"].img);
    expect(kindPhoto(MENU.slice(1), kind("meal"))).toBe(PHOTOS["Dal Makhani"].img);
    expect(kindPhoto([], kind("meal"))).toBeUndefined();
  });
});
