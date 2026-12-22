import { randomUUID } from "node:crypto";
import { getDb } from "@/db";
import { carts, users } from "@/db/schema";
import { CITY_CENTROIDS, DEMO_USER_BUDGET_PAISE, DEMO_USER_CITY, DEMO_USER_NAME } from "@/lib/constants";
import { purgeStaleEvalUsersNonFatal } from "./eval-token";

export async function createDemo() {
  const guest = await getDb().transaction(async (tx) => {
    const [user] = await tx.insert(users).values({
      name: DEMO_USER_NAME, email: `demo_${randomUUID()}@eval.twiggy.local`,
      isEval: true, city: DEMO_USER_CITY, address: "MG Road, Bengaluru",
      ...CITY_CENTROIDS[DEMO_USER_CITY], diet: "veg", allergens: [],
      defaultBudgetPaise: DEMO_USER_BUDGET_PAISE,
    }).returning();
    await tx.insert(carts).values({ userId: user.id });
    return user;
  });
  await purgeStaleEvalUsersNonFatal();
  return guest;
}
