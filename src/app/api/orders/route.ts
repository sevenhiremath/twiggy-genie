import { z } from "zod";
import { requireAuthUser } from "@/lib/auth/session";
import { placeOrder } from "@/lib/commerce/checkout";
import { listOrders } from "@/lib/commerce/orders";
import { DomainError, errorResponse, okResponse } from "@/lib/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const RestPlaceOrderSchema = z.object({
  confirmation_id: z.string().max(128).optional(),
  confirm_high_value: z.boolean().optional().default(false),
});

export async function GET(req: Request) {
  try {
    const user = await requireAuthUser(req);
    const data = await listOrders(user);
    return okResponse({ orders: data }, 200, { "Cache-Control": "no-store" });
  } catch (err) {
    return errorResponse(err, { "Cache-Control": "no-store" });
  }
}

export async function POST(req: Request) {
  try {
    const user = await requireAuthUser(req);

    let raw: unknown;
    try {
      raw = await req.json();
    } catch {
      throw new DomainError("INVALID_ARGUMENT", "Request body must be valid JSON.");
    }

    const parsed = RestPlaceOrderSchema.safeParse(raw);
    if (!parsed.success) {
      throw new DomainError(
        "INVALID_ARGUMENT",
        parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")
      );
    }

    const data = await placeOrder(user, parsed.data);
    return okResponse(data, 201, { "Cache-Control": "no-store" });
  } catch (err) {
    return errorResponse(err, { "Cache-Control": "no-store" });
  }
}
