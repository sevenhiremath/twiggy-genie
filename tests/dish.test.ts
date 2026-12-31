import "dotenv/config";
import { eq, inArray } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { getDb, getPool } from "@/db";
import { dishes, restaurants, users } from "@/db/schema";
import { createEvalUserAndToken, validateEvalTokenBody } from "@/lib/auth/eval-token";
import { getUserByBearerToken } from "@/lib/auth/session";
import { addToCart } from "@/lib/commerce/cart";
import { GUEST, listFood, whyNot } from "@/lib/food/list";
import { billFor, moreFrom, type Food } from "@/lib/food/pick";

const food = (id: string, restaurantId: string, base: string, price: number) => ({ id, restaurantId, base, price }) as Food;

it("lists the cheapest of each other dish at the same place", () => {
  const dish = food("1", "A", "Vada Pav", 100);
  const menu = [dish, food("2", "A", "Vada Pav", 50), food("3", "A", "Bhel Puri", 90), food("4", "A", "Bhel Puri", 70), food("5", "A", "Dabeli", 60), food("6", "B", "Pav Bhaji", 10)];
  expect(moreFrom(dish, menu).map((f) => f.id)).toEqual(["5", "4"]);
});

const local = describe.runIf(["127.0.0.1", "localhost", "[::1]"].includes(new URL(process.env.DATABASE_URL ?? "postgresql://invalid").hostname));
const made: string[] = [];
afterAll(async () => { if (made.length) await getDb().delete(users).where(inArray(users.id, made)); await getPool().end(); });

local("with the real menu", () => {
  it("shows the same total as the cart, also when the cart already has food", async () => {
    const token = await createEvalUserAndToken(validateEvalTokenBody({ city: "Bengaluru", diet: "nonveg", allergens: [] }));
    const user = (await getUserByBearerToken(token))!;
    made.push(user.id);
    const foods = await listFood(user);
    // One place from each delivery price.
    for (const fee of [12, 18, 25]) {
      const dish = foods.find((f) => f.delivery === fee)!;
      const other = moreFrom(dish, foods)[0];
      const add = (f: Food, quantity: number, clear_existing = false) => addToCart(user, { restaurant_id: f.restaurantId, dish_id: f.id, quantity, clear_existing });
      const first = (await add(dish, 3, true)).cart.pricing;
      expect(billFor(dish.price * 3, dish.delivery)).toEqual({ tax: first.taxes_inr, total: first.grand_total_inr });
      const second = (await add(other, 2)).cart.pricing;
      expect(billFor(other.price * 2 + first.item_total_inr, other.delivery)).toEqual({ tax: second.taxes_inr, total: second.grand_total_inr });
    }
  });

  it("says why you can't order a dish", async () => {
    const rows = await getDb().select({ dish: dishes, place: restaurants }).from(dishes).innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id));
    const here = rows.filter((r) => r.place.city === "Bengaluru" && r.place.isOpen && r.dish.isAvailable);
    const id = (test: (r: (typeof rows)[0]) => boolean, from = here) => from.find(test)!.dish.id;
    const why = async (dish: string, more = {}) => whyNot({ ...GUEST, ...more }, dish);
    expect(await why(id((r) => r.dish.vegType === "nonveg"), { diet: "veg" })).toMatchObject({ why: expect.stringContaining("isn't veg, and your account is veg only"), fixable: true });
    expect(await why(id((r) => r.dish.vegType === "veg" && !r.dish.jainFriendly), { diet: "jain" })).toMatchObject({ why: expect.stringContaining("isn't Jain") });
    expect(await why(id((r) => r.dish.allergens.includes("peanut")), { allergens: ["peanut"] })).toMatchObject({ why: expect.stringContaining("has peanut"), fixable: true });
    expect(await why(id((r) => r.place.city === "Pune", rows))).toMatchObject({ why: expect.stringContaining("is in Pune, and you're in Bengaluru") });
    expect(await why(id((r) => r.place.city === "Bengaluru" && !r.place.isOpen, rows))).toMatchObject({ why: expect.stringContaining("closed right now"), fixable: false });
    expect(await why("nope")).toMatchObject({ why: expect.stringContaining("can't find"), fixable: false });
  });
});
