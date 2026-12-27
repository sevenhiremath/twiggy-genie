import crypto from "node:crypto";
import { and, eq, gt, isNull } from "drizzle-orm";
import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";
import type { NextResponse } from "next/server";
import { getDb, withDbReadRetry } from "@/db";
import { apiTokens, users, type DietType } from "@/db/schema";
import {
  DEMO_USER_EMAIL,
  PERSONAL_TOKEN_TTL_MS,
  SESSION_COOKIE_MAX_AGE_SEC,
  SESSION_COOKIE_NAME,
} from "@/lib/constants";
import { DomainError } from "@/lib/errors";

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  isEval: boolean;
  address: string;
  city: string;
  lat: number;
  lng: number;
  diet: DietType;
  allergens: string[];
  defaultBudgetPaise: number | null;
  chatBudgetPaise?: number;
  createdAt: Date;
}

export interface SerializedUserProfile {
  id: string;
  email: string;
  name: string;
  is_eval: boolean;
  address: string;
  city: string;
  lat: number;
  lng: number;
  diet: DietType;
  allergens: string[];
  default_budget_inr: number | null;
  created_at: string;
}

export function serializeUser(user: AuthUser): SerializedUserProfile {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    is_eval: user.isEval,
    address: user.address,
    city: user.city,
    lat: user.lat,
    lng: user.lng,
    diet: user.diet,
    allergens: [...user.allergens],
    default_budget_inr:
      user.defaultBudgetPaise === null
        ? null
        : Number((user.defaultBudgetPaise / 100).toFixed(2)),
    created_at: user.createdAt.toISOString(),
  };
}

export function getSessionSecretBytes(): Uint8Array {
  const secret = process.env.SESSION_SECRET;
  if (secret && secret.length >= 16) {
    return new TextEncoder().encode(secret);
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error("SESSION_SECRET environment variable must be set (min 16 chars) in production.");
  }
  return new TextEncoder().encode("dev-insecure-twiggy-session-secret-change-in-production");
}

export function generateOpaqueToken(): { raw: string; hash: string } {
  const raw = `twg_${crypto.randomBytes(32).toString("hex")}`;
  const hash = hashOpaqueToken(raw);
  return { raw, hash };
}

export function hashOpaqueToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}

export async function signSessionJwt(userId: string, ttl = SESSION_COOKIE_MAX_AGE_SEC): Promise<string> {
  return new SignJWT({})
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setIssuedAt()
    .setExpirationTime(`${ttl}s`)
    .sign(getSessionSecretBytes());
}

export async function verifySessionJwt(token: string): Promise<string | null> {
  try {
    const { payload } = await jwtVerify(token, getSessionSecretBytes(), {
      algorithms: ["HS256"],
    });
    return typeof payload.sub === "string" && payload.sub.length > 0 ? payload.sub : null;
  } catch {
    return null;
  }
}

export function setSessionCookie(res: NextResponse, jwt: string): void {
  res.cookies.set({
    name: SESSION_COOKIE_NAME,
    value: jwt,
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_COOKIE_MAX_AGE_SEC,
  });
}

export function clearSessionCookie(res: NextResponse): void {
  res.cookies.set({
    name: SESSION_COOKIE_NAME,
    value: "",
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 0,
  });
}

const userColumns = {
  id: users.id,
  email: users.email,
  name: users.name,
  isEval: users.isEval,
  address: users.address,
  city: users.city,
  lat: users.lat,
  lng: users.lng,
  diet: users.diet,
  allergens: users.allergens,
  defaultBudgetPaise: users.defaultBudgetPaise,
  createdAt: users.createdAt,
};

export function extractBearerToken(req: Request): string | null {
  const authHeader = req.headers.get("authorization");
  if (!authHeader) return null;
  const match = authHeader.match(/^Bearer\s+(\S+)$/i);
  if (!match) return null;
  const token = match[1]?.trim();
  return token && token.length > 0 ? token : null;
}

export async function getUserByBearerToken(rawToken: string): Promise<AuthUser | null> {
  const tokenHash = hashOpaqueToken(rawToken);
  const now = new Date();
  const rows = await withDbReadRetry(() =>
    getDb()
      .select(userColumns)
      .from(apiTokens)
      .innerJoin(users, eq(apiTokens.userId, users.id))
      .where(
        and(
          eq(apiTokens.tokenHash, tokenHash),
          isNull(apiTokens.revokedAt),
          gt(apiTokens.expiresAt, now)
        )
      )
      .limit(1)
  );
  return rows[0]?.email === DEMO_USER_EMAIL ? null : (rows[0] ?? null);
}

export async function getBearerAuthUser(req: Request): Promise<AuthUser | null> {
  const rawToken = extractBearerToken(req);
  if (!rawToken) return null;
  return getUserByBearerToken(rawToken);
}

function parseCookieHeader(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null;
  const parts = cookieHeader.split(";");
  for (const part of parts) {
    const eqIndex = part.indexOf("=");
    if (eqIndex === -1) continue;
    const key = part.slice(0, eqIndex).trim();
    if (key === name) {
      return decodeURIComponent(part.slice(eqIndex + 1).trim());
    }
  }
  return null;
}

export async function getCookieAuthUser(req?: Request): Promise<AuthUser | null> {
  let rawCookie: string | null = null;
  if (req) {
    rawCookie = parseCookieHeader(req.headers.get("cookie"), SESSION_COOKIE_NAME);
  } else {
    const cookieStore = await cookies();
    rawCookie = cookieStore.get(SESSION_COOKIE_NAME)?.value ?? null;
  }
  if (!rawCookie) return null;
  const userId = await verifySessionJwt(rawCookie);
  if (!userId) return null;

  const rows = await withDbReadRetry(() =>
    getDb().select(userColumns).from(users).where(eq(users.id, userId)).limit(1)
  );
  return rows[0]?.email === DEMO_USER_EMAIL ? null : (rows[0] ?? null);
}

/**
 * Resolves the authenticated user strictly from Authorization: Bearer header first,
 * then HttpOnly session cookie. Query params (?token=) are ignored.
 */
export async function getAuthUser(req: Request): Promise<AuthUser | null> {
  const authHeader = req.headers.get("authorization");
  if (authHeader) {
    const rawToken = extractBearerToken(req);
    if (!rawToken) return null;
    return getUserByBearerToken(rawToken);
  }
  return getCookieAuthUser(req);
}

export async function requireAuthUser(req: Request): Promise<AuthUser> {
  const user = await getAuthUser(req);
  if (!user) {
    throw new DomainError("UNAUTHORIZED", "Authentication required.");
  }
  return user;
}

export async function requireCookieAuthUser(req: Request): Promise<AuthUser> {
  const user = await getCookieAuthUser(req);
  if (!user) {
    throw new DomainError("UNAUTHORIZED", "Browser session authentication required.");
  }
  return user;
}

export async function mintPersonalToken(
  userId: string
): Promise<{ token: string; expiresAt: Date }> {
  const { raw, hash } = generateOpaqueToken();
  const expiresAt = new Date(Date.now() + PERSONAL_TOKEN_TTL_MS);
  await getDb().insert(apiTokens).values({
    userId,
    tokenHash: hash,
    label: "personal",
    expiresAt,
  });
  return { token: raw, expiresAt };
}
