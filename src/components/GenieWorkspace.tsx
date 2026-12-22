"use client";

import { useCallback, useMemo, useState } from "react";
import { CartPanel } from "./CartPanel";
import { ChatPane } from "./ChatPane";
import type { GenieWorkspaceProps, TrackOrderData } from "./types";

export function GenieWorkspace(props: GenieWorkspaceProps) {
  const [refreshSignal, setRefreshSignal] = useState(0);
  const [orders, setOrders] = useState<TrackOrderData[]>(props.initialOrders);
  const [mobileTab, setMobileTab] = useState<"chat" | "cart">("chat");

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
    <main className="flex h-screen w-full flex-col lg:grid lg:grid-cols-[minmax(0,1fr)_380px] overflow-hidden bg-stone-50">
      <div className="hidden max-lg:flex border-b border-stone-200 bg-white shrink-0">
        <button
          type="button"
          onClick={() => setMobileTab("chat")}
          className={`flex-1 py-2.5 text-xs font-semibold transition-colors ${
            mobileTab === "chat"
              ? "border-b-2 border-orange-600 text-orange-700"
              : "text-stone-500"
          }`}
        >
          Genie Chat
        </button>
        <button
          type="button"
          onClick={() => setMobileTab("cart")}
          className={`flex-1 py-2.5 text-xs font-semibold transition-colors ${
            mobileTab === "cart"
              ? "border-b-2 border-orange-600 text-orange-700"
              : "text-stone-500"
          }`}
        >
          Cart &amp; Orders ({orders.filter((o) => o.status !== "DELIVERED" && o.status !== "CANCELLED").length})
        </button>
      </div>
      <div
        className={`min-h-0 min-w-0 flex-1 lg:h-full overflow-hidden ${
          mobileTab === "cart" ? "max-lg:hidden" : ""
        }`}
      >
        <ChatPane
          user={props.user}
          memory={props.memory}
          initialSessionId={props.initialSessionId}
          initialLanguageMode={props.initialLanguageMode}
          initialMessages={props.initialMessages}
          mealSlotLabel={props.mealSlotLabel}
          mealSlotHint={props.mealSlotHint}
          ordersById={ordersById}
          onCartSync={handleCartSync}
          onOrderMutation={(id) => void handleOrderMutation(id)}
          onOrderUpdate={handleOrderUpdate}
        />
      </div>
      <div
        className={`min-h-0 min-w-0 flex-1 lg:h-full overflow-hidden ${
          mobileTab === "chat" ? "max-lg:hidden" : ""
        }`}
      >
        <CartPanel
          initialCart={props.initialCart}
          orders={orders}
          refreshSignal={refreshSignal}
          onOrdersRefresh={() => void handleOrdersRefresh()}
          onOrderUpdate={handleOrderUpdate}
        />
      </div>
    </main>
  );
}
