import { z } from "zod";
import { requireAuthUser } from "@/lib/auth/session";
import { getMenu } from "@/lib/commerce/restaurants";
import { DomainError, errorResponse, okResponse } from "@/lib/errors";
import { GetMenuInputShape } from "@/lib/mcp/schemas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const GetMenuSchema = z.object(GetMenuInputShape);

function parseBoolParam(value: string | null): boolean | undefined {
  if (value === null) return undefined;
  if (value === "true" || value === "1") return true;
  if (value === "false" || value === "0") return false;
  return value as unknown as boolean;
}

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireAuthUser(req);
    const { id } = await context.params;
    const sp = new URL(req.url).searchParams;

    const parsed = GetMenuSchema.safeParse({
      restaurant_id: id,
      include_unavailable: parseBoolParam(sp.get("include_unavailable")),
      safe_only: parseBoolParam(sp.get("safe_only")),
    });
    if (!parsed.success) {
      throw new DomainError(
        "INVALID_ARGUMENT",
        parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")
      );
    }

    const data = await getMenu(user, parsed.data);
    return okResponse(data, 200, { "Cache-Control": "no-store" });
  } catch (err) {
    return errorResponse(err, { "Cache-Control": "no-store" });
  }
}
