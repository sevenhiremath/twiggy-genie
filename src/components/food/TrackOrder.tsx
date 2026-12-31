"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { TrackOrderData } from "@/components/types";
import { PHOTOS } from "@/lib/food/photos";
import { baseName, rupees } from "@/lib/food/pick";
import { Pic } from "./Shell";

export const STEPS = [
  { status: "PLACED", name: "Placed", words: "We sent your order" },
  { status: "ACCEPTED", name: "Accepted", words: "They said yes" },
  { status: "PREPARING", name: "Preparing", words: "They're cooking" },
  { status: "OUT_FOR_DELIVERY", name: "On the way", words: "It's on the way" },
  { status: "DELIVERED", name: "Delivered", words: "Time to eat" },
] as const;

/** An order that keeps itself up to date. */
export function useLiveOrder(start: TrackOrderData) {
  const [order, setOrder] = useState(start);
  const [lost, setLost] = useState(false);
  const over = order.status === "DELIVERED" || order.status === "CANCELLED";

  // The server sends a new line whenever the order moves. The browser reconnects by itself.
  useEffect(() => {
    if (over) return;
    const live = new EventSource(`/api/orders/${encodeURIComponent(start.order_id)}/stream`);
    let failed = 0;
    live.addEventListener("order_status", (e) => { failed = 0; setLost(false); setOrder(JSON.parse(e.data)); });
    live.onerror = () => {
      failed += 1;
      if (failed >= 5 || live.readyState === EventSource.CLOSED) { live.close(); setLost(true); }
    };
    return () => live.close();
  }, [start.order_id, over]);
  return { order, setOrder, lost, over };
}

export function TrackOrder({ start }: { start: TrackOrderData }) {
  const { order, setOrder, lost, over } = useLiveOrder(start);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");

  const cancel = async () => {
    setBusy(true); setNote("");
    try {
      const body = await (await fetch(`/api/orders/${encodeURIComponent(order.order_id)}/cancel`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reason: "Cancelled from the order page" }),
      })).json();
      if (body.ok) setOrder((o) => ({ ...o, status: "CANCELLED", cancellable: false, eta_minutes: null }));
      else setNote(body.error?.message ?? "Couldn't cancel that order.");
    } catch {
      setNote("Can't reach the server, so the order may not be cancelled. Reload to check.");
    }
    setBusy(false);
  };

  if (order.status === "CANCELLED") return (
    <main className="main center">
      <h1>Order cancelled</h1>
      <p className="lead">{order.restaurant_name} won&apos;t make it.</p>
      <div className="do mid"><Link className="btn" href="/">Order something else</Link></div>
    </main>
  );

  const step = STEPS.findIndex((s) => s.status === order.status);
  const bases = [...new Set(order.items.map((i) => baseName(i.name)))].filter((b) => PHOTOS[b]).slice(0, 2);
  return (
    <main className="main">
      <section className={bases.length ? "track" : "track nopic"}>
        {bases.length > 0 && (
          <div className="pics">
            {bases.map((b) => <span key={b} style={{ ["--s" as string]: PHOTOS[b].shape }}><Pic src={PHOTOS[b].img} alt={b} /></span>)}
          </div>
        )}
        <div>
          <div aria-live="polite">
            <h1>{STEPS[step].words}</h1>
            {!over && <p className="lead"><b>About {order.eta_minutes} {order.eta_minutes === 1 ? "minute" : "minutes"} to go</b></p>}
            <div className="bar" role="img" aria-label={`Step ${step + 1} of 5, ${STEPS[step].name}`}>{STEPS.map((s, i) => <i key={s.status} className={i <= step ? "on" : ""} />)}</div>
            <p>{STEPS[step].name}</p>
          </div>
          <p className="lead">{order.items.map((i) => `${i.quantity} ${i.name}`).join(", ")} from {order.restaurant_name}. {rupees(order.grand_total_inr)}</p>
          <p className="to">{over ? "Went to" : "Going to"} <b>{order.delivery_address}</b></p>
          <div className="do">
            {over ? <Link className="btn" href="/">Order something else</Link>
              : order.cancellable ? <><button type="button" className="btn second" disabled={busy} onClick={cancel}>Cancel order</button><span>You can cancel until it&apos;s on the way.</span></>
              : <span>It&apos;s too late to cancel now.</span>}
          </div>
          {note && <p className="to" role="alert"><b>{note}</b></p>}
          {lost && !over && <p className="to" role="alert"><b>We lost the live updates.</b> <button type="button" className="link" onClick={() => window.location.reload()}>Reload</button></p>}
        </div>
      </section>
    </main>
  );
}
