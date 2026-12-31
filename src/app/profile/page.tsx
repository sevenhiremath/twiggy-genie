import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Profile } from "@/components/food/Profile";
import { Shell } from "@/components/food/Shell";
import { loginFor } from "@/lib/auth/next";
import { getCookieAuthUser, serializeUser } from "@/lib/auth/session";
import { whatFits } from "@/lib/food/list";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Your profile | Twiggy Genie" };

export default async function ProfilePage() {
  const user = await getCookieAuthUser();
  if (!user) redirect(loginFor("/profile"));
  return <Shell city={user.city} signedIn><Profile user={serializeUser(user)} fits={await whatFits(user)} /></Shell>;
}
