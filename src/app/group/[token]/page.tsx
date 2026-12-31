import type { Metadata } from "next";
import { Group } from "@/components/food/Group";
import { Shell } from "@/components/food/Shell";
import { GUEST } from "@/lib/food/list";

export const metadata: Metadata = {
  title: "Join a Twiggy group order",
  robots: { index: false },
  referrer: "no-referrer",
};

export default async function GroupPage({ params }: { params: Promise<{ token: string }> }) {
  return <Shell city={GUEST.city} signedIn={false} login={null}><Group token={(await params).token} /></Shell>;
}
