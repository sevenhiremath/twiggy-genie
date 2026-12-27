import { GuestProfileSchema, viewGroup } from "@/lib/commerce/group";
import { DomainError, errorResponse, okResponse } from "@/lib/errors";
import { requestLimit } from "@/lib/request-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: Promise<{ token: string }> }) {
  try {
    const limited = await requestLimit(req, "group-view", 60);
    if (limited) return limited;
    const query = new URL(req.url).searchParams;
    const guest = GuestProfileSchema.safeParse({
      diet: query.get("diet") ?? "nonveg",
      allergens: (query.get("allergens") ?? "").split(",").filter(Boolean),
    });
    if (!guest.success) throw new DomainError("INVALID_ARGUMENT", "Unknown diet or allergen.");
    return okResponse(await viewGroup((await ctx.params).token, guest.data), 200, { "Cache-Control": "no-store" });
  } catch (err) {
    return errorResponse(err, { "Cache-Control": "no-store" });
  }
}
