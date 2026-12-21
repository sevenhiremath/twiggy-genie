import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { withUserCartTx } from "@/db";
import { cartItems, carts, orderConfirmations, users } from "@/db/schema";
import { requireAuthUser, serializeUser } from "@/lib/auth/session";
import {
  CANONICAL_CITIES,
  CITY_CENTROIDS,
  normalizeAllergens,
  normalizeCity,
  normalizeDiet,
} from "@/lib/constants";
import { DomainError, errorResponse, okResponse } from "@/lib/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UpdateProfileSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  address: z.string().trim().min(1).max(250).optional(),
  city: z.string().trim().min(1).max(60).optional(),
  diet: z.string().trim().min(1).max(32).optional(),
  allergens: z.array(z.string().trim().min(1).max(40)).optional(),
  default_budget_inr: z.number().finite().positive().max(1_000_000).nullable().optional(),
});

export async function GET(req: Request) {
  try {
    const user = await requireAuthUser(req);
    return okResponse({ user: serializeUser(user) }, 200, {
      "Cache-Control": "no-store",
    });
  } catch (err) {
    return errorResponse(err, { "Cache-Control": "no-store" });
  }
}

export async function PATCH(req: Request) {
  try {
    const user = await requireAuthUser(req);

    let raw: unknown;
    try {
      raw = await req.json();
    } catch {
      throw new DomainError("INVALID_ARGUMENT", "Request body must be valid JSON.");
    }

    const parsed = UpdateProfileSchema.safeParse(raw);
    if (!parsed.success) {
      throw new DomainError(
        "INVALID_ARGUMENT",
        parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")
      );
    }

    const updates: Partial<typeof users.$inferInsert> = {};
    let nextCity = user.city;

    if (parsed.data.name !== undefined) {
      updates.name = parsed.data.name;
    }
    if (parsed.data.address !== undefined) {
      updates.address = parsed.data.address;
    }
    if (parsed.data.city !== undefined) {
      const normalizedCity = normalizeCity(parsed.data.city);
      if (!normalizedCity) {
        throw new DomainError(
          "INVALID_ARGUMENT",
          `Unsupported city. Supported cities: ${CANONICAL_CITIES.join(", ")}.`
        );
      }
      nextCity = normalizedCity;
      updates.city = normalizedCity;
      updates.lat = CITY_CENTROIDS[normalizedCity].lat;
      updates.lng = CITY_CENTROIDS[normalizedCity].lng;
    }
    if (parsed.data.diet !== undefined) {
      const normalizedDiet = normalizeDiet(parsed.data.diet);
      if (!normalizedDiet) {
        throw new DomainError(
          "INVALID_ARGUMENT",
          "Invalid diet. Supported values: veg, jain, eggetarian, nonveg."
        );
      }
      updates.diet = normalizedDiet;
    }
    if (parsed.data.allergens !== undefined) {
      updates.allergens = normalizeAllergens(parsed.data.allergens);
    }
    if (parsed.data.default_budget_inr !== undefined) {
      updates.defaultBudgetPaise =
        parsed.data.default_budget_inr === null
          ? null
          : Math.round(parsed.data.default_budget_inr * 100);
    }

    const cityChanged = nextCity !== user.city;

    const result = await withUserCartTx(user.id, async (tx) => {
      let updatedUser = user;
      if (Object.keys(updates).length > 0) {
        const [row] = await tx
          .update(users)
          .set(updates)
          .where(eq(users.id, user.id))
          .returning();
        if (!row) {
          throw new DomainError("NOT_FOUND", "User profile not found.");
        }
        updatedUser = row;
      }

      if (cityChanged) {
        await tx.delete(cartItems).where(eq(cartItems.userId, user.id));
        await tx
          .update(carts)
          .set({
            restaurantId: null,
            version: sql`${carts.version} + 1`,
            updatedAt: new Date(),
          })
          .where(eq(carts.userId, user.id));
      } else {
        await tx
          .update(carts)
          .set({
            version: sql`${carts.version} + 1`,
            updatedAt: new Date(),
          })
          .where(eq(carts.userId, user.id));
      }

      const invalidated = await tx
        .update(orderConfirmations)
        .set({ invalidatedAt: new Date() })
        .where(
          and(
            eq(orderConfirmations.userId, user.id),
            eq(orderConfirmations.used, false),
            isNull(orderConfirmations.invalidatedAt)
          )
        )
        .returning({ id: orderConfirmations.id });

      return {
        updatedUser,
        cityChanged,
        invalidatedCount: invalidated.length,
      };
    });

    return okResponse(
      {
        user: serializeUser(result.updatedUser),
        cart_cleared: result.cityChanged,
        invalidated_confirmations: result.invalidatedCount,
      },
      200,
      { "Cache-Control": "no-store" }
    );
  } catch (err) {
    return errorResponse(err, { "Cache-Control": "no-store" });
  }
}
