import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb, withDbReadRetry } from "@/db";
import { users } from "@/db/schema";
import { verifyPassword } from "@/lib/auth/password";
import {
  serializeUser,
  setSessionCookie,
  signSessionJwt,
} from "@/lib/auth/session";
import { DomainError, errorResponse, okResponse } from "@/lib/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const LoginSchema = z.object({
  email: z.string().trim().email().max(254),
  password: z.string().min(1).max(128),
});

export async function POST(req: Request) {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return errorResponse(new DomainError("INVALID_ARGUMENT", "Invalid JSON body."));
  }

  const parsed = LoginSchema.safeParse(raw);
  if (!parsed.success) {
    return errorResponse(
      new DomainError("INVALID_ARGUMENT", "Valid email and password are required.")
    );
  }

  try {
    const email = parsed.data.email.toLowerCase();
    const rows = await withDbReadRetry(() =>
      getDb().select().from(users).where(eq(users.email, email)).limit(1)
    );
    const user = rows[0];
    if (!user || user.isEval || !verifyPassword(parsed.data.password, user.passwordHash)) {
      throw new DomainError("UNAUTHORIZED", "Invalid email or password.");
    }

    const jwt = await signSessionJwt(user.id);
    const res = okResponse({ user: serializeUser(user) }, 200, {
      "Cache-Control": "no-store",
    });
    setSessionCookie(res, jwt);
    return res;
  } catch (err) {
    return errorResponse(err);
  }
}
