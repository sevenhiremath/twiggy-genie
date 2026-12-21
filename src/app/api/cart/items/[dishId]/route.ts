import { z } from "zod";
import { requireAuthUser } from "@/lib/auth/session";
import { removeCartItem, updateCartItem } from "@/lib/commerce/cart";
import { DomainError, errorResponse, okResponse } from "@/lib/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PatchCartItemSchema = z.object({
  quantity: z.number().int().min(1).max(20),
  notes: z.string().max(200).optional(),
});

export async function PATCH(
  req: Request,
  context: { params: Promise<{ dishId: string }> }
) {
  try {
    const user = await requireAuthUser(req);
    const { dishId } = await context.params;

    let raw: unknown;
    try {
      raw = await req.json();
    } catch {
      throw new DomainError("INVALID_ARGUMENT", "Request body must be valid JSON.");
    }

    const parsed = PatchCartItemSchema.safeParse(raw);
    if (!parsed.success) {
      throw new DomainError(
        "INVALID_ARGUMENT",
        parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")
      );
    }

    const data = await updateCartItem(user, dishId, parsed.data);
    return okResponse(data, 200, { "Cache-Control": "no-store" });
  } catch (err) {
    return errorResponse(err, { "Cache-Control": "no-store" });
  }
}

export async function DELETE(
  req: Request,
  context: { params: Promise<{ dishId: string }> }
) {
  try {
    const user = await requireAuthUser(req);
    const { dishId } = await context.params;
    const data = await removeCartItem(user, dishId);
    return okResponse(data, 200, { "Cache-Control": "no-store" });
  } catch (err) {
    return errorResponse(err, { "Cache-Control": "no-store" });
  }
}
