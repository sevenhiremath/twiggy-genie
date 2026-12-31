import Link from "next/link";
import { OneDish } from "@/components/food/OneDish";
import { OrderButton } from "@/components/food/OrderButton";
import { Shell } from "@/components/food/Shell";
import { loginFor } from "@/lib/auth/next";
import { getCookieAuthUser } from "@/lib/auth/session";
import { GUEST, listFood } from "@/lib/food/list";
import { KIND } from "@/lib/food/pick";

export const dynamic = "force-dynamic";

/** A simple dish page until its own design is picked. */
export default async function DishPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await getCookieAuthUser();
  const { id } = await params;
  const food = (await listFood(user ?? GUEST)).find((f) => f.id === id);
  if (!food) return (
    <Shell city={(user ?? GUEST).city} signedIn={!!user}>
      <main className="main center">
        <h1>You can&apos;t order this one</h1>
        <p className="sub">It doesn&apos;t fit your diet or allergies, it&apos;s in another city, or it&apos;s closed right now.</p>
        <div className="links"><Link className="btn" href="/">See what you can order</Link></div>
      </main>
    </Shell>
  );
  const allergens = food.allergens.length ? `The menu lists ${food.allergens.join(", ").replaceAll("_", " ")}.` : "No allergens listed on the menu.";
  return (
    <Shell city={(user ?? GUEST).city} signedIn={!!user} login={loginFor(`/dish/${food.id}`)}>
      <main className="main">
        <OneDish food={food} text={`${KIND[food.vegType]}. Spice ${food.spice} out of 5. ${allergens}`}>
          <OrderButton dish={food} />
          <Link className="btn second" href="/">Back</Link>
        </OneDish>
      </main>
    </Shell>
  );
}
