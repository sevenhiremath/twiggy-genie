import { requireAuthUser } from "@/lib/auth/session";
import { createGroupLink } from "@/lib/commerce/group";
import { errorResponse, okResponse } from "@/lib/errors";
import { requestLimit } from "@/lib/request-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const user = await requireAuthUser(req);
    const limited = await requestLimit(req, "group-create", 10, user.id);
    if (limited) return limited;
    const { token, expires_in_sec } = await createGroupLink(user);
    return okResponse({ path: `/group/${token}`, expires_in_sec }, 201, { "Cache-Control": "no-store" });
  } catch (err) {
    return errorResponse(err, { "Cache-Control": "no-store" });
  }
}
