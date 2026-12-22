import { mintPersonalToken, requireCookieAuthUser } from "@/lib/auth/session";
import { DomainError, errorResponse, okResponse } from "@/lib/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const user = await requireCookieAuthUser(req);
    if (user.isEval) throw new DomainError("UNAUTHORIZED", "Sign up to mint personal tokens.");
    const { token, expiresAt } = await mintPersonalToken(user.id);
    return okResponse(
      {
        token,
        expires_at: expiresAt.toISOString(),
        label: "personal",
      },
      201,
      { "Cache-Control": "no-store" }
    );
  } catch (err) {
    return errorResponse(err, { "Cache-Control": "no-store" });
  }
}
