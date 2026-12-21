import { clearSessionCookie } from "@/lib/auth/session";
import { okResponse } from "@/lib/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST() {
  const res = okResponse({ logged_out: true }, 200, {
    "Cache-Control": "no-store",
  });
  clearSessionCookie(res);
  return res;
}
