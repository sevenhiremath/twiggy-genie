import { z } from "zod";
import { requireAuthUser } from "@/lib/auth/session";
import { searchRestaurants } from "@/lib/commerce/restaurants";
import { DomainError, errorResponse, okResponse } from "@/lib/errors";
import { SearchRestaurantsInputShape } from "@/lib/mcp/schemas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SearchQuerySchema = z.object(SearchRestaurantsInputShape);

function parseBoolParam(value: string | null): boolean | undefined {
  if (value === null) return undefined;
  if (value === "true" || value === "1") return true;
  if (value === "false" || value === "0") return false;
  return value as unknown as boolean;
}

function parseNumberParam(value: string | null): number | undefined {
  if (value === null || value === "") return undefined;
  const num = Number(value);
  return Number.isFinite(num) ? num : (value as unknown as number);
}

export async function GET(req: Request) {
  try {
    const user = await requireAuthUser(req);
    const sp = new URL(req.url).searchParams;

    const raw = {
      query: sp.get("query") ?? undefined,
      cuisine: sp.get("cuisine") ?? undefined,
      veg_only: parseBoolParam(sp.get("veg_only")),
      jain_only: parseBoolParam(sp.get("jain_only")),
      open_only: parseBoolParam(sp.get("open_only")),
      min_rating: parseNumberParam(sp.get("min_rating")),
      max_eta_minutes: parseNumberParam(sp.get("max_eta_minutes")),
      max_price: parseNumberParam(sp.get("max_price")),
      max_price_for_one: parseNumberParam(sp.get("max_price_for_one")),
      price_band: parseNumberParam(sp.get("price_band")),
      min_spice_level: parseNumberParam(sp.get("min_spice_level")),
      max_spice_level: parseNumberParam(sp.get("max_spice_level")),
      sort_by: sp.get("sort_by") ?? undefined,
      limit: parseNumberParam(sp.get("limit")),
    };

    const parsed = SearchQuerySchema.safeParse(raw);
    if (!parsed.success) {
      throw new DomainError(
        "INVALID_ARGUMENT",
        parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")
      );
    }

    const data = await searchRestaurants(user, parsed.data);
    return okResponse(data, 200, { "Cache-Control": "no-store" });
  } catch (err) {
    return errorResponse(err, { "Cache-Control": "no-store" });
  }
}
