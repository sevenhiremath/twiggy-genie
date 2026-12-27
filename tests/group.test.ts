import "dotenv/config";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { getDb, getPool } from "@/db";
import { users } from "@/db/schema";
import { createEvalUserAndToken, validateEvalTokenBody } from "@/lib/auth/eval-token";
import { getUserByBearerToken, signSessionJwt, verifySessionJwt, type AuthUser } from "@/lib/auth/session";
import { addToCart, appendGuestNote, viewCart } from "@/lib/commerce/cart";
import { placeOrder, previewOrder } from "@/lib/commerce/checkout";
import { addGuestItem, createGroupLink, GuestItemSchema, viewGroup } from "@/lib/commerce/group";

const ids: string[] = [];
async function host(diet = "veg", budget: number | null = null): Promise<AuthUser> {
  const token = await createEvalUserAndToken(
    validateEvalTokenBody({ diet, city: "Bengaluru", allergens: [], budget }));
  const user = (await getUserByBearerToken(token))!;
  ids.push(user.id);
  return user;
}
const start = (user: AuthUser) => addToCart(user, { restaurant_id: "R001", dish_id: "D0001", quantity: 1 });
const asha = { name: "Asha", diet: "nonveg" as const, allergens: [], quantity: 1 };

afterAll(async () => {
  for (const id of ids) await getDb().delete(users).where(eq(users.id, id));
  await getPool().end();
});

describe("group orders", () => {
  it("adds a friend's dish with their name and cancels the host's earlier preview", async () => {
    const user = await host();
    await start(user);
    const preview = await previewOrder(user);
    const { token } = await createGroupLink(user);
    await addGuestItem(token, { ...asha, dish_id: "D0005" });
    const item = (await viewCart(user)).items.find((i) => i.dish_id === "D0005");
    expect(item).toMatchObject({ quantity: 1, notes: "Asha ×1" });
    await expect(placeOrder(user, { confirmation_id: preview.confirmation_id }))
      .rejects.toMatchObject({ code: "CONFIRMATION_MISMATCH" });
  });

  it("keeps the cart safe for the host and for the friend", async () => {
    const user = await host("jain");
    const menu = await viewGroupMenu(user);
    expect(menu.length).toBeGreaterThan(0);
    const { token } = await createGroupLink(user);
    const all = await viewGroup(token, { diet: "nonveg", allergens: [] });
    const dairyFree = await viewGroup(token, { diet: "nonveg", allergens: ["dairy"] });
    const dairyDish = all.menu.find((d) => d.allergens.includes("dairy"));
    expect(dairyFree.menu.some((d) => d.allergens.includes("dairy"))).toBe(false);
    if (dairyDish) {
      await expect(addGuestItem(token, { ...asha, allergens: ["dairy"], dish_id: dairyDish.id }))
        .rejects.toMatchObject({ code: "ALLERGEN_CONFLICT" });
    }
    await expect(addGuestItem(token, { ...asha, dish_id: "D0002" })).rejects.toBeTruthy();
  });

  it("respects the host's budget", async () => {
    const user = await host("veg", 400);
    await start(user);
    const { token } = await createGroupLink(user);
    await expect(addGuestItem(token, { ...asha, dish_id: "D0012", quantity: 5 }))
      .rejects.toMatchObject({ code: "BUDGET_EXCEEDED" });
    expect((await viewCart(user)).items).toHaveLength(1);
  });

  it("closes once the host orders", async () => {
    const user = await host();
    await start(user);
    const { token } = await createGroupLink(user);
    const preview = await previewOrder(user);
    await placeOrder(user, { confirmation_id: preview.confirmation_id });
    expect((await viewGroup(token, { diet: "veg", allergens: [] })).open).toBe(false);
    await start(user);
    await expect(addGuestItem(token, { ...asha, dish_id: "D0005" })).rejects.toThrow(/already been placed/);
  });

  it("cannot be used as a login, and a login cannot be used as a link", async () => {
    const user = await host();
    await expect(createGroupLink(user)).rejects.toMatchObject({ code: "EMPTY_CART" });
    await start(user);
    const { token } = await createGroupLink(user);
    expect(await verifySessionJwt(token)).toBeNull();
    await expect(viewGroup(await signSessionJwt(user.id), { diet: "veg", allergens: [] }))
      .rejects.toMatchObject({ code: "NOT_FOUND" });
    const shown = JSON.stringify(await viewGroup(token, { diet: "veg", allergens: [] }));
    expect(shown).not.toContain(user.email);
    expect(shown).not.toContain(user.address);
  });

  it("limits names to plain letters and notes to the stored length", () => {
    expect(GuestItemSchema.safeParse({ ...asha, dish_id: "D0005", name: "<b>x</b>" }).success).toBe(false);
    expect(GuestItemSchema.safeParse({ ...asha, dish_id: "D0005", name: "आशा" }).success).toBe(true);
    expect(appendGuestNote("Asha ×1", "Ravi", 2)).toBe("Asha ×1, Ravi ×2");
    expect(appendGuestNote("x".repeat(199), "Ravi", 1)).toHaveLength(199);
  });
});

async function viewGroupMenu(user: AuthUser) {
  const { getMenu } = await import("@/lib/commerce/restaurants");
  const menu = await getMenu(user, { restaurant_id: "R001", safe_only: true });
  await addToCart(user, { restaurant_id: "R001", dish_id: menu.items[0].id, quantity: 1 });
  return menu.items;
}
