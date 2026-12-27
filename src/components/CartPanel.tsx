"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Clock,
  Minus,
  Plus,
  RefreshCw,
  ShieldCheck,
  ShoppingBag,
  Trash2,
  Users,
} from "lucide-react";
import { OrderTrackerCard } from "./OrderTrackerCard";
import type { TrackOrderData, ViewCartData } from "./types";

interface CartPanelProps {
  onCount: (value: number) => void;
  initialCart: ViewCartData;
  orders: TrackOrderData[];
  refreshSignal: number;
  onOrdersRefresh: () => void;
  onOrderUpdate: (order: TrackOrderData) => void;
}

export function CartPanel({
  onCount, initialCart,
  orders,
  refreshSignal,
  onOrdersRefresh,
  onOrderUpdate,
}: CartPanelProps) {
  const [cart, setCart] = useState<ViewCartData>(initialCart);
  useEffect(() => onCount(cart.items.reduce((sum, item) => sum + item.quantity, 0)), [cart, onCount]);
  const [busyDishId, setBusyDishId] = useState<string | null>(null);
  const [clearing, setClearing] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [groupLink, setGroupLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const fetchCart = useCallback(async () => {
    setRefreshing(true);
    try {
      const res = await fetch("/api/cart", { cache: "no-store" });
      if (!res.ok) return;
      const body = await res.json();
      if (body?.ok && body.data) {
        setCart(body.data as ViewCartData);
      }
    } catch {
      // Non-fatal background sync error
    } finally {
      setRefreshing(false);
    }
  }, []);

  // Refetch on chat tool completion / refreshSignal bump
  useEffect(() => {
    if (refreshSignal === 0) return;
    void fetchCart();
  }, [refreshSignal, fetchCart]);

  // Refetch on window focus and visibilitychange
  useEffect(() => {
    const handleFocus = () => {
      void fetchCart();
      onOrdersRefresh();
    };
    const handleVisibility = () => {
      if (document.visibilityState === "visible") {
        void fetchCart();
        onOrdersRefresh();
      }
    };
    window.addEventListener("focus", handleFocus);
    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      window.removeEventListener("focus", handleFocus);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [fetchCart, onOrdersRefresh]);

  // While friends are adding dishes, keep the host's cart current.
  useEffect(() => {
    if (!groupLink) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void fetchCart();
    }, 8000);
    return () => clearInterval(timer);
  }, [groupLink, fetchCart]);

  const invite = async () => {
    setError(null);
    try {
      let link = groupLink;
      if (!link) {
        const res = await fetch("/api/group", { method: "POST" });
        const body = await res.json();
        if (!res.ok || !body.ok) {
          setError(body?.error?.message ?? "Could not create a group link.");
          return;
        }
        link = window.location.origin + body.data.path;
        setGroupLink(link);
      }
      await navigator.clipboard.writeText(link).then(() => setCopied(true), () => setCopied(false));
    } catch {
      setError("Could not create a group link.");
    }
  };

  const updateQty = async (dishId: string, nextQty: number) => {
    setBusyDishId(dishId);
    setError(null);
    try {
      if (nextQty <= 0) {
        const res = await fetch(`/api/cart/items/${encodeURIComponent(dishId)}`, {
          method: "DELETE",
        });
        const body = await res.json();
        if (!res.ok || !body.ok) {
          setError(body?.error?.message ?? "Couldn't remove that dish.");
          return;
        }
        setCart(body.data as ViewCartData);
      } else {
        const res = await fetch(`/api/cart/items/${encodeURIComponent(dishId)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ quantity: nextQty }),
        });
        const body = await res.json();
        if (!res.ok || !body.ok) {
          setError(body?.error?.message ?? "Couldn't change the quantity.");
          return;
        }
        setCart(body.data as ViewCartData);
      }
    } catch {
      setError("Can't reach the server, so your cart may not have changed. Refresh to check.");
    } finally {
      setBusyDishId(null);
    }
  };

  const handleClear = async () => {
    setClearing(true);
    setError(null);
    try {
      const res = await fetch("/api/cart", { method: "DELETE" });
      const body = await res.json();
      if (!res.ok || !body.ok) {
        setError(body?.error?.message ?? "Couldn't clear your cart.");
        return;
      }
      setCart(body.data as ViewCartData);
    } catch {
      setError("Can't reach the server, so your cart may not have cleared. Refresh to check.");
    } finally {
      setClearing(false);
    }
  };

  const activeOrders = orders.filter(
    (o) => o.status !== "DELIVERED" && o.status !== "CANCELLED"
  );
  const recentOrders = orders
    .filter((o) => o.status === "DELIVERED" || o.status === "CANCELLED")
    .slice(0, 3);

  return (
    <aside className="flex h-full flex-col gap-4 overflow-y-auto bg-stone-50 p-4 border-l border-stone-200">
      {/* Your cart Section */}
      <section className="rounded-2xl border border-stone-200 bg-white p-4 shadow-sm">
        <div className="flex items-center justify-between gap-2 pb-3 border-b border-stone-100">
          <div className="flex items-center gap-2">
            <ShoppingBag className="h-4 w-4 text-orange-600" />
            <h2 className="text-sm font-semibold text-stone-900">Live Cart</h2>
            <span className="rounded-full bg-stone-100 px-2 py-0.5 text-[11px] font-medium text-stone-600">
              {cart.items.reduce((sum, item) => sum + item.quantity, 0)}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void fetchCart()}
              title="Refresh cart"
              className="rounded-lg p-1.5 text-stone-400 hover:bg-stone-100 hover:text-stone-700 transition-colors"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`}
              />
            </button>
            {!cart.empty && (
              <button
                type="button"
                onClick={handleClear}
                disabled={clearing}
                className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-stone-500 hover:bg-rose-50 hover:text-rose-700 transition-colors disabled:opacity-60"
              >
                <Trash2 className="h-3 w-3" />
                Clear
              </button>
            )}
          </div>
        </div>

        {error && (
          <div className="mt-3 rounded-xl bg-rose-50 px-3 py-2 text-xs text-rose-700 border border-rose-200">
            {error}
          </div>
        )}

        {cart.empty || !cart.restaurant ? (
          <div className="py-8 text-center">
            <ShoppingBag className="mx-auto h-7 w-7 text-stone-300" />
            <p className="mt-2 text-xs font-medium text-stone-600">
              Your cart is empty
            </p>
            <p className="mt-1 text-[11px] text-stone-400">
              Pick something in chat to see it here.
            </p>
          </div>
        ) : (
          <div className="mt-3 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-sm font-semibold text-stone-900 truncate">
                  {cart.restaurant.name}
                </p>
                <p className="text-[11px] text-stone-500 inline-flex items-center gap-1.5">
                  <span>{cart.restaurant.city}</span>
                  <span>·</span>
                  <span className="inline-flex items-center gap-0.5">
                    <Clock className="h-3 w-3" />
                    {cart.restaurant.eta_minutes}m
                  </span>
                </p>
              </div>
              {cart.has_active_confirmation && (
                <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-50 border border-emerald-200 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
                  <ShieldCheck className="h-3 w-3" />
                  Preview ready
                </span>
              )}
            </div>

            <ul className="divide-y divide-stone-100">
              {cart.items.map((item) => {
                const isBusy = busyDishId === item.dish_id;
                return (
                  <li key={item.dish_id} className="py-2.5 flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-medium text-stone-900 leading-snug">
                        {item.name}
                      </p>
                      <p className="text-[11px] text-stone-400 mt-0.5">
                        ₹{item.unit_price_inr.toFixed(2)} · {item.veg_type}
                        {item.jain_friendly ? " · Jain" : ""} · spice {item.spice_level}/5
                      </p>
                      {item.notes && <p className="mt-0.5 text-[11px] text-stone-600">{item.notes}</p>}
                    </div>
                    <div className="flex flex-col items-end gap-1 shrink-0">
                      <div className="inline-flex items-center rounded-lg border border-stone-200 bg-stone-50">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => updateQty(item.dish_id, item.quantity - 1)}
                          className="p-1 text-stone-600 hover:bg-stone-200/70 rounded-l-lg disabled:opacity-40"
                          aria-label={`Decrease quantity of ${item.name}`}
                        >
                          <Minus className="h-3 w-3" />
                        </button>
                        <span className="w-6 text-center text-xs font-semibold text-stone-900">
                          {item.quantity}
                        </span>
                        <button
                          type="button"
                          disabled={isBusy || item.quantity >= 20}
                          onClick={() => updateQty(item.dish_id, item.quantity + 1)}
                          className="p-1 text-stone-600 hover:bg-stone-200/70 rounded-r-lg disabled:opacity-40"
                          aria-label={`Increase quantity of ${item.name}`}
                        >
                          <Plus className="h-3 w-3" />
                        </button>
                      </div>
                      <span className="text-xs font-medium text-stone-800">
                        ₹{item.line_total_inr.toFixed(2)}
                      </span>
                    </div>
                  </li>
                );
              })}
            </ul>

            <div className="border-t border-stone-100 pt-3">
              <button type="button" onClick={() => void invite()}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-stone-300 px-3 py-2 text-xs font-semibold text-stone-800 hover:bg-stone-50">
                <Users className="h-3.5 w-3.5" />
                {copied ? "Link copied" : groupLink ? "Copy group link" : "Invite friends to add dishes"}
              </button>
              {groupLink && (
                <>
                  <input readOnly aria-label="Group order link" value={groupLink} onFocus={(e) => e.target.select()}
                    className="mt-2 w-full rounded-lg border border-stone-200 bg-stone-50 px-2 py-1.5 text-[11px] text-stone-600" />
                  <p className="mt-1 text-[11px] text-stone-500">
                    Works for 2 hours or until you order. Only you can place the order.
                  </p>
                </>
              )}
            </div>

            <div className="space-y-1.5 border-t border-stone-100 pt-3 text-xs">
              <div className="flex justify-between text-stone-500">
                <span>Item total</span>
                <span>₹{cart.pricing.item_total_inr.toFixed(2)}</span>
              </div>
              <div className="flex justify-between text-stone-500">
                <span>Delivery fee</span>
                <span>₹{cart.pricing.delivery_fee_inr.toFixed(2)}</span>
              </div>
              <div className="flex justify-between text-stone-500">
                <span>GST (5%)</span>
                <span>₹{cart.pricing.taxes_inr.toFixed(2)}</span>
              </div>
              <div className="flex justify-between border-t border-stone-100 pt-2 text-sm font-semibold text-stone-900">
                <span>To pay</span>
                <span>₹{cart.pricing.grand_total_inr.toFixed(2)}</span>
              </div>
            </div>

            {cart.budget_inr !== null && (
              <div
                className={`flex items-center justify-between rounded-xl px-3 py-2 text-[11px] font-medium ${
                  cart.within_budget
                    ? "bg-emerald-50 text-emerald-700 border border-emerald-200/70"
                    : "bg-amber-50 text-amber-800 border border-amber-200"
                }`}
              >
                <span className="inline-flex items-center gap-1.5">
                  {cart.within_budget ? (
                    <ShieldCheck className="h-3.5 w-3.5" />
                  ) : (
                    <AlertTriangle className="h-3.5 w-3.5" />
                  )}
                  {cart.within_budget ? "Within budget" : "Over budget"}
                </span>
                <span>₹{cart.budget_inr.toFixed(0)} cap</span>
              </div>
            )}

            {cart.pricing.grand_total_inr > 2000 && (
              <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-800">
                Orders above ₹2,000 need two yeses before they go through.
              </div>
            )}
          </div>
        )}
      </section>

      {/* Active Orders */}
      {activeOrders.length > 0 && (
        <section className="space-y-2.5">
          <h2 className="px-1 text-xs font-semibold uppercase tracking-wider text-stone-500">
            Live Orders
          </h2>
          {activeOrders.map((order) => (
            <OrderTrackerCard
              key={order.order_id}
              initialOrder={order}
              onOrderUpdate={onOrderUpdate}
            />
          ))}
        </section>
      )}

      {/* Recent Orders */}
      {recentOrders.length > 0 && (
        <section className="space-y-2.5">
          <h2 className="px-1 text-xs font-semibold uppercase tracking-wider text-stone-500">
            Recent Orders
          </h2>
          {recentOrders.map((order) => (
            <OrderTrackerCard
              key={order.order_id}
              initialOrder={order}
              onOrderUpdate={onOrderUpdate}
              compact
            />
          ))}
        </section>
      )}
    </aside>
  );
}
