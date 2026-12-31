"use client";

import { useCallback, useState } from "react";
import { CartPanel } from "@/components/CartPanel";
import type { TrackOrderData, ViewCartData } from "@/components/types";

interface Preview { confirmation_id: string; delivery_address: string; pricing: { grand_total_inr: number }; requires_extra_reconfirmation: boolean }

async function post(url: string, body: unknown) {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const json = await res.json();
  if (!json.ok) throw new Error(json.error?.message);
  return json.data;
}

/** The cart, then a check of the total and address, then the order. Above ₹2,000 it asks twice. */
export function CartPage({ cart, initialOrders }: { cart: ViewCartData; initialOrders: TrackOrderData[] }) {
  const [orders, setOrders] = useState(initialOrders);
  const [count, setCount] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [sure, setSure] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const loadOrders = useCallback(async () => {
    const body = await fetch("/api/orders", { cache: "no-store" }).then((r) => r.json()).catch(() => null);
    if (body?.ok) setOrders(body.data.orders);
  }, []);
  const updateOrder = useCallback((next: TrackOrderData) => setOrders((all) => all.map((o) => (o.order_id === next.order_id ? next : o))), []);
  // Any change to the cart means checking the total again.
  const onCount = useCallback((n: number) => { setCount(n); setPreview(null); setSure(false); }, []);

  const run = async (work: () => Promise<void>) => {
    setBusy(true); setError("");
    try { await work(); } catch (e) { setError((e instanceof Error && e.message) || "Can't reach the server. Please try again."); setPreview(null); setSure(false); }
    setBusy(false);
  };
  const check = () => run(async () => setPreview(await post("/api/orders/preview", {})));
  const place = () => run(async () => {
    if (preview!.requires_extra_reconfirmation && !sure) return setSure(true);
    await post("/api/orders", { confirmation_id: preview!.confirmation_id, confirm_high_value: sure });
    await loadOrders();
    setRefresh((n) => n + 1);
  });
  const total = preview && `₹${preview.pricing.grand_total_inr.toFixed(2)}`;

  return (
    <main className="main">
      <h1 className="center">Your cart</h1>
      <div className="pay" style={{ marginTop: 24 }}>
        {count > 0 && (preview ? (
          <>
            <p className="sub" style={{ marginBottom: 14 }}>{sure ? `This order is above ₹2,000. Are you sure?` : `${total} to ${preview.delivery_address}`}</p>
            <button type="button" className="btn" disabled={busy} onClick={place}>{sure ? `Yes, order for ${total}` : `Place order · ${total}`}</button>
          </>
        ) : <button type="button" className="btn" disabled={busy} onClick={check}>Check total and order</button>)}
        {error && <p className="sub" role="alert">{error}</p>}
      </div>
      <div className="cart">
        <CartPanel initialCart={cart} orders={orders} refreshSignal={refresh} onCount={onCount} onOrdersRefresh={() => void loadOrders()} onOrderUpdate={updateOrder} />
      </div>
    </main>
  );
}
