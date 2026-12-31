import { z } from "zod";
import { requireAuthUser } from "@/lib/auth/session";
import { CANONICAL_CITIES, CITY_CENTROIDS } from "@/lib/constants";
import { DomainError, errorResponse, okResponse } from "@/lib/errors";
import { whatFits } from "@/lib/food/list";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Schema = z.object({
  city: z.enum(CANONICAL_CITIES),
  diet: z.enum(["veg", "jain", "eggetarian", "nonveg"]),
  allergens: z.array(z.string().trim().min(1).max(40)).max(50),
});

/** How many dishes fit a diet and allergies that aren't saved yet. POST keeps allergies out of the address. */
export async function POST(req: Request) {
  try {
    await requireAuthUser(req);
    const parsed = Schema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) throw new DomainError("INVALID_ARGUMENT", "Pick a city, a diet and any allergies.");
    return okResponse(await whatFits({ ...parsed.data, ...CITY_CENTROIDS[parsed.data.city] }), 200, { "Cache-Control": "no-store" });
  } catch (err) {
    return errorResponse(err, { "Cache-Control": "no-store" });
  }
}
