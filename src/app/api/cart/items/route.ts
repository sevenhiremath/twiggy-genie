import { z } from "zod";
import { requireAuthUser } from "@/lib/auth/session";
import { addToCart } from "@/lib/commerce/cart";
import { DomainError, errorResponse, okResponse } from "@/lib/errors";
import { AddToCartInputShape } from "@/lib/mcp/schemas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const AddToCartSchema = z.object(AddToCartInputShape);

export async function POST(req: Request) {
  try {
    const user = await requireAuthUser(req);

    let raw: unknown;
    try {
      raw = await req.json();
    } catch {
      throw new DomainError("INVALID_ARGUMENT", "Request body must be valid JSON.");
    }

    const parsed = AddToCartSchema.safeParse(raw);
    if (!parsed.success) {
      throw new DomainError(
        "INVALID_ARGUMENT",
        parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")
      );
    }

    const data = await addToCart(user, parsed.data);
    return okResponse(data, 200, { "Cache-Control": "no-store" });
  } catch (err) {
    return errorResponse(err, { "Cache-Control": "no-store" });
  }
}
