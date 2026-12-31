import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Shell } from "@/components/food/Shell";
import { TrackOrder } from "@/components/food/TrackOrder";
import { loginFor } from "@/lib/auth/next";
import { getCookieAuthUser } from "@/lib/auth/session";
import { trackOrder } from "@/lib/commerce/orders";
import { DomainError } from "@/lib/errors";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Your order | Twiggy Genie" };

export default async function OrderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await getCookieAuthUser();
  if (!user) redirect(loginFor(`/order/${id}`));
  const order = await trackOrder(user, id).catch((e) => {
    if (e instanceof DomainError && e.code === "NOT_FOUND") return null;
    throw e;
  });
  return (
    <Shell city={user.city} signedIn>
      {order ? <TrackOrder start={order} /> : (
        <main className="main center">
          <h1>We can&apos;t find that order</h1>
          <div className="do mid"><Link className="btn" href="/cart">See your orders</Link></div>
        </main>
      )}
    </Shell>
  );
}
