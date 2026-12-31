import { z } from "zod";
import { getCookieAuthUser } from "@/lib/auth/session";
import { ALLERGEN_SYNONYMS } from "@/lib/constants";
import { DomainError, errorResponse, okResponse } from "@/lib/errors";
import { askAi } from "@/lib/food/ask-ai";
import { GUEST, listFood } from "@/lib/food/list";
import { PHOTOS } from "@/lib/food/photos";
import { choose, limitsIn, merge, saysNothing, understand, why, type Wants } from "@/lib/food/pick";
import { requestLimit } from "@/lib/request-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const Body = z.object({
  wants: z.object({
    type: z.enum(["snack", "meal", "sweet"]).optional(),
    diet: z.enum(["veg", "jain", "eggetarian", "nonveg"]).optional(),
    maxToPay: z.number().positive().max(100_000).optional(),
    maxMinutes: z.number().positive().max(600).optional(),
    heat: z.enum(["mild", "medium", "spicy"]).optional(),
    allergens: z.array(z.enum(Object.keys(ALLERGEN_SYNONYMS) as [string, ...string[]])).max(10).optional(),
    words: z.string().max(60).optional(),
    surprise: z.boolean().optional(),
  }).default({}),
  text: z.string().trim().max(300).optional(),
  seen: z.array(z.string().max(16)).max(200).default([]),
});

/** Picks one dish from what someone tapped or typed. */
export async function POST(req: Request) {
  try {
    const parsed = Body.safeParse(await req.json().catch(() => null));
    if (!parsed.success) throw new DomainError("INVALID_ARGUMENT", "That didn't work. Try saying it another way.");
    const { text, seen } = parsed.data;
    const user = await getCookieAuthUser(req);
    // Typed messages can call a paid or limited AI, so they get a lower limit.
    const limited = await requestLimit(req, text ? "pick-ai" : "pick", text ? 10 : 60, user?.id);
    if (limited) return limited;

    const foods = await listFood(user ?? GUEST);
    let wants: Wants = parsed.data.wants;
    let readBy: "ai" | "rules" | null = null;
    if (text) {
      const fromAi = await askAi(text);
      readBy = fromAi ? "ai" : "rules";
      const heard = merge(fromAi ?? understand(text, foods), limitsIn(text));
      if (saysNothing(heard)) return okResponse({ food: null, wants, readBy, message: "I didn't get that. Try a taste, a price or a dish, like spicy, under 200 or dosa." });
      wants = merge(wants, heard);
    }
    const food = choose(foods, wants, seen, (base) => base in PHOTOS);
    return okResponse(
      food
        ? { food, wants, readBy, message: why(food, wants) }
        : { food: null, wants: parsed.data.wants, readBy, message: wants.words ? `I can't find ${wants.words} that fits near you. Try something else.` : "Nothing near you fits all of that. Try changing one thing." },
      200, { "Cache-Control": "no-store" }
    );
  } catch (err) {
    return errorResponse(err, { "Cache-Control": "no-store" });
  }
}
