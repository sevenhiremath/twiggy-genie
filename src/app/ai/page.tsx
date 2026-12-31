import type { Metadata } from "next";
import { AskGenie } from "@/components/food/AskGenie";
import { Shell } from "@/components/food/Shell";
import { loginFor } from "@/lib/auth/next";
import { getCookieAuthUser } from "@/lib/auth/session";
import { GUEST } from "@/lib/food/list";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Let AI help you | Twiggy Genie" };

export default async function AiPage() {
  const user = await getCookieAuthUser();
  const diet = (user ?? GUEST).diet;
  return (
    <Shell city={(user ?? GUEST).city} signedIn={!!user} login={loginFor("/ai")}>
      <AskGenie vegOnly={diet === "veg" || diet === "jain"} />
    </Shell>
  );
}
