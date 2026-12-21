import { z } from "zod";
import { requireAuthUser } from "@/lib/auth/session";
import { previewOrder } from "@/lib/commerce/checkout";
import { DomainError, errorResponse, okResponse } from "@/lib/errors";
import { PreviewOrderInputShape } from "@/lib/mcp/schemas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PreviewOrderSchema = z.object(PreviewOrderInputShape);

export async function POST(req: Request) {
  try {
    const user = await requireAuthUser(req);

    const text = await req.text();
    let raw: unknown = {};
    if (text.trim().length > 0) {
      try {
        raw = JSON.parse(text);
      } catch {
        throw new DomainError("INVALID_ARGUMENT", "Request body must be valid JSON.");
      }
    }

    const parsed = PreviewOrderSchema.safeParse(raw);
    if (!parsed.success) {
      throw new DomainError(
        "INVALID_ARGUMENT",
        parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")
      );
    }

    const data = await previewOrder(user, parsed.data);
    return okResponse(data, 200, { "Cache-Control": "no-store" });
  } catch (err) {
    return errorResponse(err, { "Cache-Control": "no-store" });
  }
}
