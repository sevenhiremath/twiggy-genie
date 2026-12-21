import { NextResponse } from "next/server";
import {
  createEvalUserAndToken,
  validateEvalTokenBody,
} from "@/lib/auth/eval-token";
import { DomainError, errorResponse } from "@/lib/errors";
import { checkRateLimit, extractClientIp } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const ip = extractClientIp(req.headers);
  const rl = checkRateLimit(ip, 300, 60_000);
  if (!rl.allowed) {
    return NextResponse.json(
      {
        ok: false,
        error: {
          code: "INVALID_ARGUMENT",
          message: "Rate limit exceeded. Try again shortly.",
          severity: "recoverable",
          recovery_hint: "Wait before requesting another eval token.",
        },
      },
      {
        status: 429,
        headers: {
          "Retry-After": String(rl.retryAfterSeconds),
          "Cache-Control": "no-store",
        },
      }
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return errorResponse(
      new DomainError("INVALID_ARGUMENT", "Request body must be valid JSON."),
      { "Cache-Control": "no-store" }
    );
  }

  try {
    const profile = validateEvalTokenBody(body);
    const token = await createEvalUserAndToken(profile);
    return NextResponse.json(
      { token },
      {
        status: 200,
        headers: { "Cache-Control": "no-store" },
      }
    );
  } catch (err) {
    return errorResponse(err, { "Cache-Control": "no-store" });
  }
}
