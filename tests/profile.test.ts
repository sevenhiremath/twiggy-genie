import "dotenv/config";
import { eq, inArray } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { POST as fits } from "@/app/api/fits/route";
import { PATCH as saveProfile } from "@/app/api/profile/route";
import { getDb, getPool } from "@/db";
import { users } from "@/db/schema";
import { createEvalUserAndToken, validateEvalTokenBody } from "@/lib/auth/eval-token";
import { getUserByBearerToken } from "@/lib/auth/session";
import { addToCart, viewCart } from "@/lib/commerce/cart";
import { previewOrder } from "@/lib/commerce/checkout";
import { listFood } from "@/lib/food/list";

const local = describe.runIf(["127.0.0.1", "localhost", "[::1]"].includes(new URL(process.env.DATABASE_URL ?? "postgresql://invalid").hostname));
const made: string[] = [];
afterAll(async () => { if (made.length) await getDb().delete(users).where(inArray(users.id, made)); await getPool().end(); });

async function someone() {
  const token = await createEvalUserAndToken(validateEvalTokenBody({ city: "Bengaluru", diet: "nonveg", allergens: [] }));
  const load = async () => (await getUserByBearerToken(token))!;
  const user = await load();
  made.push(user.id);
  const call = async (route: (req: Request) => Promise<Response>, method: string, body: object, auth = `Bearer ${token}`) => {
    const res = await route(new Request("http://localhost/api", { method, headers: { "content-type": "application/json", authorization: auth }, body: JSON.stringify(body) }));
    return { status: res.status, body: await res.json() };
  };
  return { user, load, call };
}

local("the profile page", () => {
  it("counts the dishes you'd get, without saving anything", async () => {
    const { user, load, call } = await someone();
    const choice = { city: "Bengaluru", diet: "jain", allergens: ["peanut"] };
    const seen = (await call(fits, "POST", choice)).body.data;
    expect((await load()).diet).toBe("nonveg");
    expect(seen.count).toBeLessThan((await listFood(user)).length);

    await call(saveProfile, "PATCH", choice);
    const foods = await listFood(await load());
    expect(seen.count).toBe(foods.length);
    for (const name of seen.photos) expect(foods.some((f) => f.base === name)).toBe(true);
  });

  it("only answers people who are logged in, about cities and diets we have", async () => {
    const { call } = await someone();
    const choice = { city: "Pune", diet: "veg", allergens: [] };
    expect((await call(fits, "POST", choice, "")).status).toBe(401);
    expect((await call(fits, "POST", { ...choice, city: "Paris" })).status).toBe(400);
    expect((await call(fits, "POST", { ...choice, diet: "any" })).status).toBe(400);
  });

  it("won't order food that stopped fitting after you changed your diet or allergies", async () => {
    const { user, load, call } = await someone();
    const dish = (await listFood(user)).find((f) => f.vegType === "nonveg")!;
    await addToCart(user, { restaurant_id: dish.restaurantId, dish_id: dish.id, quantity: 1 });
    await expect(previewOrder(await load())).resolves.toBeTruthy();
    await call(saveProfile, "PATCH", { diet: "veg" });
    await expect(previewOrder(await load())).rejects.toMatchObject({ code: "DIET_VIOLATION" });
    await call(saveProfile, "PATCH", { diet: "nonveg", allergens: [dish.base.toLowerCase()] });
    await expect(previewOrder(await load())).rejects.toMatchObject({ code: "ALLERGEN_CONFLICT" });
  });

  it("empties the cart when you move, and keeps it when you don't", async () => {
    const { user, load, call } = await someone();
    const dish = (await listFood(user))[0];
    await addToCart(user, { restaurant_id: dish.restaurantId, dish_id: dish.id, quantity: 1 });
    expect((await call(saveProfile, "PATCH", { name: "New name", city: "Bengaluru" })).body.data.cart_cleared).toBe(false);
    expect((await viewCart(await load())).items).toHaveLength(1);
    expect((await call(saveProfile, "PATCH", { city: "Pune" })).body.data.cart_cleared).toBe(true);
    expect((await viewCart(await load())).items).toHaveLength(0);
  });

  it("removes the spending limit when it's left empty", async () => {
    const { user, load, call } = await someone();
    await call(saveProfile, "PATCH", { default_budget_inr: 250.5 });
    expect((await load()).defaultBudgetPaise).toBe(25050);
    await call(saveProfile, "PATCH", { default_budget_inr: null });
    const [row] = await getDb().select().from(users).where(eq(users.id, user.id));
    expect(row.defaultBudgetPaise).toBeNull();
  });
});
