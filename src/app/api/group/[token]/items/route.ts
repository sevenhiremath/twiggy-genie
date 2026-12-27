import { addGuestItem, GuestItemSchema } from "@/lib/commerce/group";
import { DomainError, errorResponse, okResponse } from "@/lib/errors";
import { requestLimit } from "@/lib/request-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request, ctx: { params: Promise<{ token: string }> }) {
  try {
    const limited = await requestLimit(req, "group-add", 20);
    if (limited) return limited;
    const input = GuestItemSchema.safeParse(await req.json().catch(() => null));
    if (!input.success) {
      throw new DomainError("INVALID_ARGUMENT", input.error.issues[0]?.path[0] === "name"
        ? "Enter your name using letters only, up to 24." : "That item could not be added.");
    }
    await addGuestItem((await ctx.params).token, input.data);
    return okResponse({ added: true }, 201, { "Cache-Control": "no-store" });
  } catch (err) {
    return errorResponse(err, { "Cache-Control": "no-store" });
  }
}
