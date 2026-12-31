import "dotenv/config";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { getDb, getPool } from "@/db";
import { users } from "@/db/schema";
import { createEvalUserAndToken, validateEvalTokenBody } from "@/lib/auth/eval-token";
import { getUserByBearerToken, signSessionJwt, verifySessionJwt, type AuthUser } from "@/lib/auth/session";
import { addToCart, appendGuestNote, viewCart } from "@/lib/commerce/cart";
import { getMenu } from "@/lib/commerce/restaurants";
import { placeOrder, previewOrder } from "@/lib/commerce/checkout";
import { byPerson, bySize, sizeOf } from "@/lib/food/group";
import { addGuestItem, createGroupLink, GuestItemSchema, strictestProfile, viewGroup } from "@/lib/commerce/group";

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

  it("only offers a Jain friend Jain food, also when the host is veg", async () => {
    const user = await host("veg");
    await start(user);
    const { token } = await createGroupLink(user);
    const { items } = await getMenu({ ...user, diet: "jain" }, { restaurant_id: "R001" });
    const jain = items.filter((i) => i.jain_friendly && i.safety.allowed_for_user).map((i) => i.id);
    const notJain = items.find((i) => i.veg_type === "veg" && !i.jain_friendly)!;
    expect((await viewGroup(token, { diet: "jain", allergens: [] })).menu.map((d) => d.id).sort()).toEqual(jain.sort());
    await expect(addGuestItem(token, { ...asha, diet: "jain", dish_id: notJain.id })).rejects.toMatchObject({ code: "DIET_VIOLATION" });
  });

  it("hides and refuses food a friend is allergic to", async () => {
    const user = await host("nonveg");
    await start(user);
    const { token } = await createGroupLink(user);
    const all = (await viewGroup(token, { diet: "nonveg", allergens: [] })).menu;
    const dish = all.find((d) => d.allergens.length > 0)!;
    const allergy = dish.allergens[0];
    const safe = (await viewGroup(token, { diet: "nonveg", allergens: [allergy] })).menu;
    expect(safe.map((d) => d.id)).toEqual(all.filter((d) => !d.allergens.includes(allergy)).map((d) => d.id));
    await expect(addGuestItem(token, { ...asha, allergens: [allergy], dish_id: dish.id })).rejects.toMatchObject({ code: "ALLERGEN_CONFLICT" });
  });

  it("uses the stricter diet, whoever has it", () => {
    const strict = ["jain", "veg", "eggetarian", "nonveg"] as const;
    for (const [i, a] of strict.entries()) for (const [j, b] of strict.entries()) {
      expect(strictestProfile({ diet: a, allergens: [] } as unknown as AuthUser, { diet: b, allergens: [] }).diet).toBe(strict[Math.min(i, j)]);
    }
  });

  it("shows who ordered what, and it adds up to the food on the bill", async () => {
    const user = await host();
    await start(user);
    const { token } = await createGroupLink(user);
    await addGuestItem(token, { ...asha, dish_id: "D0001", quantity: 2 });
    await addGuestItem(token, { ...asha, name: "Ravi", dish_id: "D0005" });
    const seen = await viewGroup(token, { diet: "nonveg", allergens: [] });
    expect(seen.people.map((p) => [p.name, p.host, p.dishes.map((d) => d.quantity)])).toEqual([[seen.host_name, true, [1]], ["Asha", false, [2]], ["Ravi", false, [1]]]);
    const cart = await viewCart(user);
    expect(seen.people.flatMap((p) => p.dishes).reduce((sum, d) => sum + d.total_inr, 0)).toBeCloseTo(cart.pricing.item_total_inr);
    expect([seen.total_inr, seen.delivery_inr]).toEqual([cart.pricing.grand_total_inr, cart.pricing.delivery_fee_inr]);
  });

  it("splits a dish by the names in its note", () => {
    const line = (quantity: number, notes: string) => [{ name: "Vada Pav", quantity, unit_price_inr: 92.5, notes }];
    const split = (quantity: number, notes: string) => byPerson(line(quantity, notes), "Rohan").map((p) => [p.name, p.dishes[0].quantity]);
    expect(split(4, "Asha ×1, Ravi ×1, Asha ×1")).toEqual([["Rohan", 1], ["Asha", 2], ["Ravi", 1]]);
    expect(split(1, "Asha ×1, Ravi ×2")).toEqual([["Asha", 1]]); // the host took some off
    expect(split(2, "less spicy, no onion")).toEqual([["Rohan", 2]]);
    expect(JSON.stringify(byPerson(line(2, "ring the back door, Asha ×1"), "Rohan"))).not.toContain("back door");
    expect(byPerson(line(2, "Rohan ×1"), "Rohan").map((p) => p.host)).toEqual([true, false]); // a friend with the host's name
  });

  it("puts sizes of one dish together, cheapest first", () => {
    const d = (id: string, name: string, price_inr: number, allergens: string[] = []) => ({ id, name, price_inr, spice_level: 2, allergens });
    const [vada, dosa] = bySize([d("1", "Vada Pav (Large)", 120), d("2", "Vada Pav", 90), d("3", "Vada Pav", 90), d("4", "Vada Pav", 90, ["peanut"]), d("5", "Masala Dosa (Regular)", 200)]);
    expect(vada.map((x) => x.id)).toEqual(["2", "4", "1"]);
    expect([sizeOf(vada[0].name), sizeOf(vada[2].name), sizeOf(dosa[0].name)]).toEqual(["", "Large", "Regular"]);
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
