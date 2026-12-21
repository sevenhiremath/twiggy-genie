import { requireAuthUser, serializeUser } from "@/lib/auth/session";
import { errorResponse, okResponse } from "@/lib/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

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
