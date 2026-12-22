import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { z } from "zod";
import * as schema from "@/db/schema";
import { getPool, withDbReadRetry } from "@/db";
import { carts, users } from "@/db/schema";
import { hashPassword } from "@/lib/auth/password";
import {
  serializeUser,
  setSessionCookie,
  signSessionJwt,
} from "@/lib/auth/session";
import {
  CANONICAL_CITIES,
  CITY_CENTROIDS,
  normalizeAllergens,
  normalizeCity,
  normalizeDiet,
} from "@/lib/constants";
import { DomainError, errorResponse, okResponse } from "@/lib/errors";

import { requestLimit } from "@/lib/request-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SignupSchema = z.object({
  email: z.string().trim().email().max(254),
  password: z.string().min(8).max(128),
  name: z.string().trim().min(1).max(80),
  address: z.string().trim().min(1).max(250).optional(),
  city: z.string().trim().min(1).max(60),
  diet: z.string().trim().min(1).max(32),
  allergens: z.array(z.string().trim().min(1).max(40)).nullish(),
  default_budget_inr: z.number().finite().positive().max(1_000_000).nullish(),
});

export async function POST(req: Request) {
  const limited = await requestLimit(req, "signup", 10);
  if (limited) return limited;
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return errorResponse(new DomainError("INVALID_ARGUMENT", "Invalid JSON body."));
  }

  const parsed = SignupSchema.safeParse(raw);
  if (!parsed.success) {
    return errorResponse(
      new DomainError(
        "INVALID_ARGUMENT",
        parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")
      )
    );
  }

  const city = normalizeCity(parsed.data.city);
  if (!city) {
    return errorResponse(
      new DomainError(
        "INVALID_ARGUMENT",
        `Unsupported city. Supported cities: ${CANONICAL_CITIES.join(", ")}.`
      )
    );
  }

  const diet = normalizeDiet(parsed.data.diet);
  if (!diet) {
    return errorResponse(
      new DomainError(
        "INVALID_ARGUMENT",
        "Invalid diet. Supported values: veg, jain, eggetarian, nonveg."
      )
    );
  }

  const email = parsed.data.email.toLowerCase();
  const allergens = normalizeAllergens(parsed.data.allergens ?? []);
  const address = parsed.data.address ?? `City Center, ${city}`;
  const centroid = CITY_CENTROIDS[city];
  const defaultBudgetPaise =
    parsed.data.default_budget_inr == null
      ? null
      : Math.round(parsed.data.default_budget_inr * 100);
  const passwordHash = hashPassword(parsed.data.password);

  try {
    const client = await withDbReadRetry(() => getPool().connect());
    let createdUser: typeof users.$inferSelect;
    try {
      await client.query("BEGIN");
      const tx = drizzle(client, { schema });

      const existing = await tx
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, email))
        .limit(1);
      if (existing.length > 0) {
        throw new DomainError("INVALID_ARGUMENT", "An account with this email already exists.");
      }

      const [inserted] = await tx
        .insert(users)
        .values({
          email,
          passwordHash,
          name: parsed.data.name,
          isEval: false,
          address,
          city,
          lat: centroid.lat,
          lng: centroid.lng,
          diet,
          allergens,
          defaultBudgetPaise,
        })
        .returning();

      await tx.insert(carts).values({
        userId: inserted.id,
        restaurantId: null,
        version: 1,
      });

      await client.query("COMMIT");
      createdUser = inserted;
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // Ignore rollback error
      }
      throw err;
    } finally {
      client.release();
    }

    const jwt = await signSessionJwt(createdUser.id);
    const res = okResponse({ user: serializeUser(createdUser) }, 201, {
      "Cache-Control": "no-store",
    });
    setSessionCookie(res, jwt);
    return res;
  } catch (err) {
    return errorResponse(err);
  }
}
