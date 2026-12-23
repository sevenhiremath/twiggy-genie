"use client";

import { useCallback, useMemo, useState, useRef } from "react";
import { CartPanel } from "./CartPanel";
import { ChatPane } from "./ChatPane";
import type { GenieWorkspaceProps, TrackOrderData } from "./types";

export function GenieWorkspace(props: GenieWorkspaceProps) {
  const [refreshSignal, setRefreshSignal] = useState(0);
  const [orders, setOrders] = useState<TrackOrderData[]>(props.initialOrders);
  const drawer = useRef<HTMLDialogElement>(null);
  const [count, setCount] = useState(0);

  const handleCartSync = useCallback(() => {
    setRefreshSignal((prev) => prev + 1);
  }, []);

  const handleOrdersRefresh = useCallback(async () => {
    try {
      const res = await fetch("/api/orders", { cache: "no-store" });
      if (!res.ok) return;
      const body = await res.json();
      if (body?.ok && Array.isArray(body.data?.orders)) {
        setOrders(body.data.orders as TrackOrderData[]);
      }
    } catch {
      // Ignore background refresh error
    }
  }, []);

  const handleOrderMutation = useCallback(async (orderId: string) => {
    try {
      const res = await fetch(`/api/orders/${encodeURIComponent(orderId)}`, {
        cache: "no-store",
      });
      if (!res.ok) {
        await handleOrdersRefresh();
        return;
      }
      const body = await res.json();
      if (body?.ok && body.data) {
        const nextOrder = body.data as TrackOrderData;
        setOrders((prev) => {
          const exists = prev.some((o) => o.order_id === nextOrder.order_id);
          if (exists) {
            return prev.map((o) =>
              o.order_id === nextOrder.order_id ? nextOrder : o
            );
          }
          return [nextOrder, ...prev];
        });
      }
    } catch {
      await handleOrdersRefresh();
    }
  }, [handleOrdersRefresh]);

  const handleOrderUpdate = useCallback((updated: TrackOrderData) => {
    setOrders((prev) => {
      const exists = prev.some((o) => o.order_id === updated.order_id);
      if (exists) {
        return prev.map((o) => (o.order_id === updated.order_id ? updated : o));
      }
      return [updated, ...prev];
    });
  }, []);

  const ordersById = useMemo(() => {
    const map = new Map<string, TrackOrderData>();
    for (const o of orders) {
      map.set(o.order_id, o);
    }
    return map;
  }, [orders]);

  return (
    <main className="workspace">
        <ChatPane
          cartCount={count}
          openCart={() => { drawer.current?.showModal(); handleCartSync(); void handleOrdersRefresh(); }}
          user={props.user}
          memory={props.memory}
          initialSessionId={props.initialSessionId}
          initialLanguageMode={props.initialLanguageMode}
          initialOrderLimits={props.initialOrderLimits}
          initialMessages={props.initialMessages}
          mealSlotLabel={props.mealSlotLabel}
          mealSlotHint={props.mealSlotHint}
          ordersById={ordersById}
          onCartSync={handleCartSync}
          onOrderMutation={(id) => void handleOrderMutation(id)}
          onOrderUpdate={handleOrderUpdate}
        />
      <dialog ref={drawer} className="drawer" aria-label="Cart and orders"
        onClick={event => { if (event.target === drawer.current) drawer.current?.close(); }}>
        <form method="dialog"><button>Close ×</button></form>
        <CartPanel
          onCount={setCount}
          initialCart={props.initialCart}
          orders={orders}
          refreshSignal={refreshSignal}
          onOrdersRefresh={() => void handleOrdersRefresh()}
          onOrderUpdate={handleOrderUpdate}
        />
      </dialog>
    </main>
  );
}
