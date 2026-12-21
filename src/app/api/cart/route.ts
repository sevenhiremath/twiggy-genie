import { requireAuthUser } from "@/lib/auth/session";
import { clearCart, viewCart } from "@/lib/commerce/cart";
import { errorResponse, okResponse } from "@/lib/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  try {
    const user = await requireAuthUser(req);
    const data = await viewCart(user);
    return okResponse(data, 200, { "Cache-Control": "no-store" });
  } catch (err) {
    return errorResponse(err, { "Cache-Control": "no-store" });
  }
}

export async function DELETE(req: Request) {
  try {
    const user = await requireAuthUser(req);
    const data = await clearCart(user);
    return okResponse(data, 200, { "Cache-Control": "no-store" });
  } catch (err) {
    return errorResponse(err, { "Cache-Control": "no-store" });
  }
}
