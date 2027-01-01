import { z } from "zod";
import { getCookieAuthUser } from "@/lib/auth/session";
import { DomainError, errorResponse, okResponse } from "@/lib/errors";
import { searchAi } from "@/lib/food/ask-ai";
import { GUEST, listFood } from "@/lib/food/list";
import { requestLimit } from "@/lib/request-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const Body = z.object({ text: z.string().trim().min(1).max(200) });

/** Has the AI read what someone typed in the search bar. `heard` is null when no AI answers. */
export async function POST(req: Request) {
  try {
    const parsed = Body.safeParse(await req.json().catch(() => null));
    if (!parsed.success) throw new DomainError("INVALID_ARGUMENT", "That didn't work. Try another word.");
    const user = await getCookieAuthUser(req);
    const limited = await requestLimit(req, "search-ai", 20, user?.id);
    if (limited) return limited;
    const heard = await searchAi(parsed.data.text, await listFood(user ?? GUEST));
    return okResponse({ heard }, 200, { "Cache-Control": "no-store" });
  } catch (err) {
    return errorResponse(err, { "Cache-Control": "no-store" });
  }
}
