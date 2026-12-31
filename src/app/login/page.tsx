import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Login } from "@/components/food/Login";
import { Shell } from "@/components/food/Shell";
import { safeNext } from "@/lib/auth/next";
import { getCookieAuthUser } from "@/lib/auth/session";
import { GUEST } from "@/lib/food/list";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Log in | Twiggy Genie" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string | string[]; new?: string }> }) {
  const query = await searchParams;
  const next = safeNext(query.next);
  if (await getCookieAuthUser()) redirect(next);
  return <Shell city={GUEST.city} signedIn={false} login={null}><Login next={next} start={query.new ? "account" : "login"} /></Shell>;
}
