import crypto from "node:crypto";
import { eq } from "drizzle-orm";
import { jwtVerify, SignJWT } from "jose";
import { z } from "zod";
import { getDb, withDbReadRetry } from "@/db";
import { users, type DietType } from "@/db/schema";
import { getSessionSecretBytes, type AuthUser } from "@/lib/auth/session";
import { ALLERGEN_SYNONYMS, CANONICAL_DIETS } from "@/lib/constants";
import { DomainError } from "@/lib/errors";
import { byPerson } from "@/lib/food/group";
import { stricterDiet } from "@/lib/guardrails/diet";
import { addToCart, viewCart } from "./cart";
import { getMenu } from "./restaurants";

export const GROUP_LINK_TTL_SEC = 2 * 60 * 60;

const ALLERGENS = Object.keys(ALLERGEN_SYNONYMS) as [string, ...string[]];

export const GuestProfileSchema = z.object({
  diet: z.enum(CANONICAL_DIETS as unknown as [DietType, ...DietType[]]),
  allergens: z.array(z.enum(ALLERGENS)).max(ALLERGENS.length),
});

export const GuestItemSchema = GuestProfileSchema.extend({
  name: z.string().trim().regex(/^[\p{L}\p{M}][\p{L}\p{M} .'-]{0,23}$/u, "Use letters only, up to 24."),
  dish_id: z.string().trim().min(1).max(32),
  quantity: z.number().int().min(1).max(5),
});

type GuestProfile = z.infer<typeof GuestProfileSchema>;

// A separate key, so a shared link can never be used as the host's login cookie.
function groupKey(): Uint8Array {
  return crypto.createHmac("sha256", getSessionSecretBytes()).update("twiggy-group-link-v1").digest();
}

export async function createGroupLink(host: AuthUser): Promise<{ token: string; expires_in_sec: number }> {
  const cart = await viewCart(host);
  if (!cart.restaurant) {
    throw new DomainError("EMPTY_CART", "Add a dish first, so your friends know which restaurant it is.");
  }
  const token = await new SignJWT({ rid: cart.restaurant.id })
    .setProtectedHeader({ alg: "HS256" }).setSubject(host.id).setIssuedAt()
    .setExpirationTime(`${GROUP_LINK_TTL_SEC}s`).sign(groupKey());
  return { token, expires_in_sec: GROUP_LINK_TTL_SEC };
}

async function openLink(token: string) {
  const payload = await jwtVerify(token, groupKey(), { algorithms: ["HS256"] })
    .then((r) => r.payload, () => null);
  if (!payload?.sub || !payload.iat || typeof payload.rid !== "string") {
    throw new DomainError("NOT_FOUND", "This group link is invalid or has expired.");
  }
  const hostId = payload.sub;
  const [row] = await withDbReadRetry(() => getDb().select().from(users).where(eq(users.id, hostId)).limit(1));
  if (!row) throw new DomainError("NOT_FOUND", "This group link is invalid or has expired.");
  const host: AuthUser = row;
  return { host, restaurantId: payload.rid, createdAt: new Date(payload.iat * 1000) };
}

/** The host's cart must stay safe for the host, and each dish safe for the friend who picks it. */
export function strictestProfile(host: AuthUser, guest: GuestProfile): AuthUser {
  return {
    ...host,
    diet: stricterDiet(host.diet, guest.diet),
    allergens: [...new Set([...host.allergens, ...guest.allergens])],
    chatBudgetPaise: host.defaultBudgetPaise ?? undefined,
  };
}

const firstName = (host: AuthUser) => host.name.trim().split(/\s+/)[0] || "Your friend";

/** What a friend may see. Never includes the host's address, email, diet or allergens. */
export async function viewGroup(token: string, guest: GuestProfile) {
  const { host, restaurantId } = await openLink(token);
  const [menu, cart] = await Promise.all([
    getMenu(strictestProfile(host, guest), { restaurant_id: restaurantId }),
    viewCart(host),
  ]);
  const open = cart.restaurant?.id === restaurantId;
  const safe = menu.items.filter((i) => i.safety.allowed_for_user);
  return {
    open,
    host_name: firstName(host),
    restaurant: { name: menu.restaurant.name, cuisine: menu.restaurant.cuisine, rating: menu.restaurant.rating },
    hidden_count: menu.items.length - safe.length,
    menu: safe.map((i) => ({
      id: i.id, name: i.name, price_inr: i.price_inr, veg_type: i.veg_type,
      spice_level: i.spice_level, allergens: i.allergens, rating: i.rating,
    })),
    people: open ? byPerson(cart.items, firstName(host)) : [],
    delivery_inr: open ? cart.pricing.delivery_fee_inr : 0,
    total_inr: open ? cart.pricing.grand_total_inr : 0,
  };
}

export async function addGuestItem(token: string, input: z.infer<typeof GuestItemSchema>) {
  const { host, restaurantId, createdAt } = await openLink(token);
  try {
    await addToCart(
      strictestProfile(host, input),
      { restaurant_id: restaurantId, dish_id: input.dish_id, quantity: input.quantity },
      { name: input.name, linkCreatedAt: createdAt }
    );
  } catch (err) {
    if (err instanceof DomainError && err.code === "BUDGET_EXCEEDED") {
      throw new DomainError("BUDGET_EXCEEDED", `That would take the order over ${firstName(host)}'s limit. Try something smaller.`);
    }
    if (err instanceof DomainError && (err.code === "DIET_VIOLATION" || err.code === "ALLERGEN_CONFLICT")) {
      throw new DomainError(err.code, "That dish isn't safe for everyone in this order. Please pick another.");
    }
    throw err;
  }
}
