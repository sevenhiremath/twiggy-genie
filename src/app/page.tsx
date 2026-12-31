import { FinishOrder } from "@/components/food/FinishOrder";
import { FoodList } from "@/components/food/FoodList";
import { Shell } from "@/components/food/Shell";
import { getCookieAuthUser } from "@/lib/auth/session";
import { GUEST, listFood } from "@/lib/food/list";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const user = await getCookieAuthUser();
  const eater = user ?? GUEST;
  return (
    <Shell home city={eater.city} signedIn={!!user}>
      {user && <FinishOrder />}
      <FoodList foods={await listFood(eater)} />
    </Shell>
  );
}
