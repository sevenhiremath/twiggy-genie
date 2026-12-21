import { count } from "drizzle-orm";
import { getDb, withDbReadRetry } from "@/db";
import { dishes, restaurants } from "@/db/schema";
import { errorResponse, okResponse } from "@/lib/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const [restCount, dishCount] = await withDbReadRetry(() =>
      Promise.all([
        getDb().select({ value: count() }).from(restaurants),
        getDb().select({ value: count() }).from(dishes),
      ])
    );

    return okResponse(
      {
        status: "ok",
        restaurants: Number(restCount[0]?.value ?? 0),
        dishes: Number(dishCount[0]?.value ?? 0),
      },
      200,
      { "Cache-Control": "no-store" }
    );
  } catch (err) {
    return errorResponse(err, { "Cache-Control": "no-store" });
  }
}
