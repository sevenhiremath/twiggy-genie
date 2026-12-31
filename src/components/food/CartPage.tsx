"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import type { TrackOrderData, ViewCartData } from "@/components/types";
import { PHOTOS } from "@/lib/food/photos";
import { baseName, KIND, rupees } from "@/lib/food/pick";
import { Pic } from "./Shell";
import { STEPS } from "./TrackOrder";

const OFFLINE = "Can't reach the server. Check your connection and try again.";

async function call(url: string, method = "GET", body?: unknown) {
  const res = await fetch(url, {
    method,
    cache: "no-store",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  }).catch(() => null);
  const json = await res?.json().catch(() => null);
  if (!json) throw new Error(OFFLINE);
  if (!json.ok) throw new Error(json.error?.message ?? "That didn't work. Please try again.");
  return json.data;
}

export function CartPage({ start, address, orders }: { start: ViewCartData; address: string; orders: TrackOrderData[] }) {
  const router = useRouter();
  const [cart, setCart] = useState(start);
  const [busy, setBusy] = useState(false);
  const [sure, setSure] = useState(false);
  const [note, setNote] = useState("");
  const [link, setLink] = useState("");
  const [copied, setCopied] = useState(false);
  const total = cart.pricing.grand_total_inr;

  const reload = useCallback(async () => {
    try { setCart(await call("/api/cart")); } catch { /* keep showing the last cart */ }
  }, []);
  // Any change to the total means asking again.
  useEffect(() => setSure(false), [total]);
  useEffect(() => {
    window.addEventListener("focus", reload);
    // While friends are adding dishes, keep up with them.
    const timer = link ? setInterval(reload, 8000) : undefined;
    return () => { window.removeEventListener("focus", reload); clearInterval(timer); };
  }, [link, reload]);

  const run = async (work: () => Promise<void>) => {
    setBusy(true); setNote("");
    try { await work(); } catch (e) { setNote((e as Error).message); }
    setBusy(false);
  };
  const setCount = (id: string, quantity: number) => run(async () => {
    const url = `/api/cart/items/${encodeURIComponent(id)}`;
    setCart(await (quantity ? call(url, "PATCH", { quantity }) : call(url, "DELETE")));
  });
  const invite = () => run(async () => {
    const url = link || window.location.origin + (await call("/api/group", "POST")).path;
    setLink(url);
    setCopied(await navigator.clipboard.writeText(url).then(() => true, () => false));
  });
  const order = () => run(async () => {
    const check = await call("/api/orders/preview", "POST", {});
    if (check.pricing.grand_total_inr !== total) {
      await reload();
      return setNote("Your cart changed. Check the new total, then order.");
    }
    if (check.requires_extra_reconfirmation && !sure) return setSure(true);
    try {
      const placed = await call("/api/orders", "POST", { confirmation_id: check.confirmation_id, confirm_high_value: sure });
      router.push(`/order/${placed.order_id}`);
    } catch (e) {
      throw (e as Error).message === OFFLINE ? new Error("We lost the connection. Check your orders below before you try again.") : e;
    }
  });

  return (
    <main className="main">
      <Active orders={orders} />
      {cart.empty || !cart.restaurant ? (
        <section className="center">
          <h1>Your cart is empty</h1>
          <div className="do mid"><Link className="btn" href="/">See all dishes</Link><Link className="btn second" href="/ai">Let AI help you</Link></div>
        </section>
      ) : (
        <>
          <h1>Your cart</h1>
          <p className="lead">From {cart.restaurant.name}. About {cart.restaurant.eta_minutes} minutes.</p>
          <div className="cols" aria-busy={busy}>
            <section aria-label="Your food">
              {cart.items.map((d) => {
                const photo = PHOTOS[baseName(d.name)];
                return (
                  <article key={d.dish_id} className={photo ? "item" : "item nopic"} style={{ ["--s" as string]: photo?.shape }}>
                    {photo && <Pic src={photo.img} alt="" />}
                    <div>
                      <div className="name"><span>{d.name}</span><span>{rupees(d.line_total_inr)}</span></div>
                      <p className="facts">{KIND[d.veg_type]}. Spice {d.spice_level} out of 5</p>
                      {d.notes && <p className="serves">{d.notes}</p>}
                      <div className="count" role="group" aria-label={`How many ${d.name}`}>
                        <button type="button" disabled={busy} onClick={() => setCount(d.dish_id, d.quantity - 1)} aria-label={`One less ${d.name}`}>&minus;</button>
                        <b aria-live="polite">{d.quantity}</b>
                        <button type="button" disabled={busy || d.quantity >= 20} onClick={() => setCount(d.dish_id, d.quantity + 1)} aria-label={`One more ${d.name}`}>+</button>
                      </div>
                    </div>
                  </article>
                );
              })}
              <div className="more">
                <Link className="link" href="/">Add more dishes</Link>
                <button type="button" className="link" disabled={busy} onClick={invite}>{copied ? "Link copied" : link ? "Copy the link again" : "Invite friends to add dishes"}</button>
                <button type="button" className="link" disabled={busy} onClick={() => run(async () => setCart(await call("/api/cart", "DELETE")))}>Empty cart</button>
              </div>
              {link && (
                <div className="invite">
                  <input readOnly value={link} aria-label="Link for your friends" onFocus={(e) => e.target.select()} />
                  <p>Send this to your friends. It works for 2 hours or until you order, and only you can order.</p>
                </div>
              )}
            </section>
            <section>
              <div className="bill" role="group" aria-label="Bill">
                <p><span>Food</span><span>{rupees(cart.pricing.item_total_inr)}</span></p>
                <p><span>Delivery</span><span>{rupees(cart.pricing.delivery_fee_inr)}</span></p>
                <p><span>GST, 5%</span><span>{rupees(cart.pricing.taxes_inr)}</span></p>
                <p className="sum"><span>To pay</span><span>{rupees(total)}</span></p>
              </div>
              <p className="to">Going to <b>{address}</b></p>
              {!cart.within_budget ? (
                <p className="to" role="alert"><b>This is over your {rupees(cart.budget_inr!)} budget.</b> Take something off, or change it in your <Link className="link" href="/profile">profile</Link>.</p>
              ) : (
                <>
                  {sure && <p className="to" role="alert"><b>This is over ₹2,000. Are you sure?</b></p>}
                  <button type="button" className="btn wide" disabled={busy} onClick={order}>{sure ? "Yes, order" : "Order"} for {rupees(total)}</button>
                </>
              )}
            </section>
          </div>
        </>
      )}
      {note && <p className="lead" role="alert"><b>{note}</b></p>}
      <Past orders={orders} />
    </main>
  );
}

const over = (o: TrackOrderData) => o.status === "DELIVERED" || o.status === "CANCELLED";

function Active({ orders }: { orders: TrackOrderData[] }) {
  return orders.filter((o) => !over(o)).map((o) => (
    <p className="live" key={o.order_id}><b>{o.restaurant_name}: {STEPS.find((s) => s.status === o.status)?.words.toLowerCase()}.</b> <Link className="link" href={`/order/${o.order_id}`}>See your order</Link></p>
  ));
}

function Past({ orders }: { orders: TrackOrderData[] }) {
  const old = orders.filter(over).slice(0, 5);
  if (!old.length) return null;
  return (
    <section className="past">
      <h2>Past orders</h2>
      {old.map((o) => (
        <p key={o.order_id}><Link className="link" href={`/order/${o.order_id}`}>{o.restaurant_name}</Link><span>{rupees(o.grand_total_inr)}</span><span>{o.status === "DELIVERED" ? "Delivered" : "Cancelled"}</span></p>
      ))}
    </section>
  );
}
