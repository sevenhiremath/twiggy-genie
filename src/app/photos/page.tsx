import type { Metadata } from "next";
import { Pic, Shell } from "@/components/food/Shell";
import { getCookieAuthUser } from "@/lib/auth/session";
import { PHOTOS } from "@/lib/food/photos";
import { GUEST } from "@/lib/food/list";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Who took the photos | Twiggy Genie" };

export default async function PhotosPage() {
  const user = await getCookieAuthUser();
  return (
    <Shell city={(user ?? GUEST).city} signedIn={!!user}>
      <main className="main">
        <h1 className="center">Every photo here is real</h1>
        <p className="sub">These people took them and shared them on Wikimedia Commons. We resize them, and trim the edges of some.</p>
        <div className="credits">
          {Object.entries(PHOTOS).map(([dish, p]) => (
            <article key={dish}>
              <Pic src={p.img} alt={dish} />
              <b>{dish}</b>
              <p>Photo by {p.by}</p>
              <p><a href={p.page}>See the original</a>, {p.licenseUrl ? <a href={p.licenseUrl}>{p.license}</a> : p.license}</p>
            </article>
          ))}
        </div>
      </main>
    </Shell>
  );
}
