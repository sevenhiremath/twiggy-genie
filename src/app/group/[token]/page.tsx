import type { Metadata } from "next";
import { GroupOrder } from "@/components/GroupOrder";

export const metadata: Metadata = {
  title: "Join a Twiggy group order",
  robots: { index: false },
  referrer: "no-referrer",
};

export default async function GroupPage({ params }: { params: Promise<{ token: string }> }) {
  return <GroupOrder token={(await params).token} />;
}
