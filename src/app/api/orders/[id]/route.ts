import { requireAuthUser } from "@/lib/auth/session";
import { trackOrder } from "@/lib/commerce/orders";
import { errorResponse, okResponse } from "@/lib/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireAuthUser(req);
    const { id } = await context.params;
    const data = await trackOrder(user, id);
    return okResponse(data, 200, { "Cache-Control": "no-store" });
  } catch (err) {
    return errorResponse(err, { "Cache-Control": "no-store" });
  }
}
