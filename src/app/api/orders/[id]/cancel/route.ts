import { z } from "zod";
import { requireAuthUser } from "@/lib/auth/session";
import { cancelOrder } from "@/lib/commerce/orders";
import { DomainError, errorResponse, okResponse } from "@/lib/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CancelBodySchema = z.object({
  reason: z.string().max(200).optional(),
});

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireAuthUser(req);
    const { id } = await context.params;

    const text = await req.text();
    let raw: unknown = {};
    if (text.trim().length > 0) {
      try {
        raw = JSON.parse(text);
      } catch {
        throw new DomainError("INVALID_ARGUMENT", "Request body must be valid JSON.");
      }
    }

    const parsed = CancelBodySchema.safeParse(raw);
    if (!parsed.success) {
      throw new DomainError(
        "INVALID_ARGUMENT",
        parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")
      );
    }

    const data = await cancelOrder(user, id, parsed.data.reason);
    return okResponse(data, 200, { "Cache-Control": "no-store" });
  } catch (err) {
    return errorResponse(err, { "Cache-Control": "no-store" });
  }
}
