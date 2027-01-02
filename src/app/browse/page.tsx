import type { Metadata } from "next";
import { BrowseFood } from "@/components/food/BrowseFood";
import { Shell } from "@/components/food/Shell";
import { getCookieAuthUser } from "@/lib/auth/session";
import { GUEST, listFood } from "@/lib/food/list";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Browse food | Twiggy Genie" };

export default async function BrowsePage() {
  const user = await getCookieAuthUser();
  const eater = user ?? GUEST;
  return (
    <Shell home city={eater.city} signedIn={!!user}>
      <BrowseFood foods={await listFood(eater)} />
    </Shell>
  );
}
