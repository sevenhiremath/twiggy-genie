import crypto from "node:crypto";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "@/db/schema";
import { getDb, getPool, withDbReadRetry } from "@/db";
import { apiTokens, carts, users } from "@/db/schema";
import {
  CANONICAL_CITIES,
  CITY_CENTROIDS,
  EVAL_TOKEN_TTL_MS,
  EVAL_USER_RETENTION_HOURS,
  normalizeAllergens,
  normalizeCity,
  normalizeDiet,
  type CanonicalCity,
} from "@/lib/constants";
import { DomainError } from "@/lib/errors";
import { generateOpaqueToken } from "./session";

const EvalTokenInputSchema = z.object({
  diet: z.string({
    required_error: "diet is required.",
    invalid_type_error: "diet must be a string.",
  }),
  city: z.string({
    required_error: "city is required.",
    invalid_type_error: "city must be a string.",
  }),
  allergens: z
    .array(
      z.string({
        invalid_type_error: "Each allergen must be a non-empty string.",
      })
    )
    .nullish(),
  budget: z.unknown().optional(),
});

export interface NormalizedEvalProfile {
  diet: schema.DietType;
  city: CanonicalCity;
  allergens: string[];
  defaultBudgetPaise: number | null;
}

export function validateEvalTokenBody(rawBody: unknown): NormalizedEvalProfile {
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    throw new DomainError("INVALID_ARGUMENT", "Request body must be a JSON object.");
  }

  const parsed = EvalTokenInputSchema.safeParse(rawBody);
  if (!parsed.success) {
    throw new DomainError(
      "INVALID_ARGUMENT",
      parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "),
      {
        details: {
          issues: parsed.error.issues.map((i) => ({
            field: i.path.join("."),
            message: i.message,
          })),
        },
      }
    );
  }

  const diet = normalizeDiet(parsed.data.diet);
  if (!diet) {
    throw new DomainError(
      "INVALID_ARGUMENT",
      "Invalid diet. Supported values: veg, jain, eggetarian, nonveg.",
      { details: { field: "diet", received: parsed.data.diet } }
    );
  }

  const city = normalizeCity(parsed.data.city);
  if (!city) {
    throw new DomainError(
      "INVALID_ARGUMENT",
      `Unsupported city. Supported cities: ${CANONICAL_CITIES.join(", ")}.`,
      {
        details: {
          field: "city",
          received: parsed.data.city,
          supported_cities: [...CANONICAL_CITIES],
        },
      }
    );
  }

  const rawAllergens = parsed.data.allergens ?? [];
  const trimmedAllergens: string[] = [];
  for (const item of rawAllergens) {
    const trimmed = item.trim();
    if (!trimmed) {
      throw new DomainError(
        "INVALID_ARGUMENT",
        "allergens must contain only non-empty strings.",
        { details: { field: "allergens" } }
      );
    }
    trimmedAllergens.push(trimmed);
  }
  const allergens = normalizeAllergens(trimmedAllergens);

  let defaultBudgetPaise: number | null = null;
  const rawBudget = (rawBody as Record<string, unknown>).budget;
  if (rawBudget !== undefined && rawBudget !== null) {
    if (
      typeof rawBudget !== "number" ||
      !Number.isFinite(rawBudget) ||
      rawBudget <= 0
    ) {
      throw new DomainError(
        "INVALID_ARGUMENT",
        "budget must be a positive finite number, null, or omitted.",
        { details: { field: "budget", received: rawBudget } }
      );
    }
    defaultBudgetPaise = Math.round(rawBudget * 100);
    if (defaultBudgetPaise <= 0) {
      throw new DomainError(
        "INVALID_ARGUMENT",
        "budget must be greater than zero.",
        { details: { field: "budget", received: rawBudget } }
      );
    }
  }

  return {
    diet,
    city,
    allergens,
    defaultBudgetPaise,
  };
}

export async function purgeStaleEvalUsersNonFatal(): Promise<void> {
  try {
    await getDb().execute(sql`
      DELETE FROM users
      WHERE id IN (
        SELECT id FROM users
        WHERE is_eval = true
          AND created_at < NOW() - (${EVAL_USER_RETENTION_HOURS} * INTERVAL '1 hour')
        LIMIT 50
      )
    `);
  } catch (err) {
    console.warn("[eval-token] non-fatal 48h purge failed:", err);
  }
}

export async function createEvalUserAndToken(
  profile: NormalizedEvalProfile
): Promise<string> {
  const centroid = CITY_CENTROIDS[profile.city];
  const email = `eval_${crypto.randomUUID()}@eval.twiggy.local`;
  const { raw, hash } = generateOpaqueToken();
  const expiresAt = new Date(Date.now() + EVAL_TOKEN_TTL_MS);

  const client = await withDbReadRetry(() => getPool().connect());
  try {
    await client.query("BEGIN");
    const tx = drizzle(client, { schema });

    const [createdUser] = await tx
      .insert(users)
      .values({
        email,
        passwordHash: null,
        name: "Eval User",
        isEval: true,
        address: `City Center, ${profile.city}`,
        city: profile.city,
        lat: centroid.lat,
        lng: centroid.lng,
        diet: profile.diet,
        allergens: profile.allergens,
        defaultBudgetPaise: profile.defaultBudgetPaise,
      })
      .returning({ id: users.id });

    await tx.insert(carts).values({
      userId: createdUser.id,
      restaurantId: null,
      version: 1,
    });

    await tx.insert(apiTokens).values({
      userId: createdUser.id,
      tokenHash: hash,
      label: "eval",
      expiresAt,
    });

    await client.query("COMMIT");
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Ignore rollback error if connection dropped
    }
    throw err;
  } finally {
    client.release();
  }

  await purgeStaleEvalUsersNonFatal();
  return raw;
}
