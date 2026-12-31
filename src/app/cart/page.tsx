import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { CartPage } from "@/components/food/CartPage";
import { Shell } from "@/components/food/Shell";
import { loginFor } from "@/lib/auth/next";
import { getCookieAuthUser } from "@/lib/auth/session";
import { viewCart } from "@/lib/commerce/cart";
import { listOrders } from "@/lib/commerce/orders";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Your cart | Twiggy Genie" };

export default async function Cart() {
  const user = await getCookieAuthUser();
  if (!user) redirect(loginFor("/cart"));
  const [cart, orders] = await Promise.all([viewCart(user), listOrders(user)]);
  return <Shell city={user.city} signedIn><CartPage start={cart} address={user.address} orders={orders} /></Shell>;
}
