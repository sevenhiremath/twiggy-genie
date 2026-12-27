"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Clock, Loader2, MapPin, XCircle } from "lucide-react";
import type { OrderStatus } from "@/db/schema";
import type { TrackOrderData } from "./types";

const STEPS: Array<{ status: OrderStatus; label: string }> = [
  { status: "PLACED", label: "Placed" },
  { status: "ACCEPTED", label: "Accepted" },
  { status: "PREPARING", label: "Preparing" },
  { status: "OUT_FOR_DELIVERY", label: "On the way" },
  { status: "DELIVERED", label: "Delivered" },
];

const STATUS_INDEX: Record<OrderStatus, number> = {
  PLACED: 0,
  ACCEPTED: 1,
  PREPARING: 2,
  OUT_FOR_DELIVERY: 3,
  DELIVERED: 4,
  CANCELLED: -1,
};

interface OrderTrackerCardProps {
  initialOrder: TrackOrderData;
  onOrderUpdate?: (order: TrackOrderData) => void;
  compact?: boolean;
}

export function OrderTrackerCard({
  initialOrder,
  onOrderUpdate,
  compact = false,
}: OrderTrackerCardProps) {
  const [order, setOrder] = useState<TrackOrderData>(initialOrder);
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [streamState, setStreamState] = useState<"live" | "done" | "disconnected">(
    initialOrder.status === "DELIVERED" || initialOrder.status === "CANCELLED"
      ? "done"
      : "live"
  );

  const consecutiveErrorsRef = useRef(0);
  const onOrderUpdateRef = useRef(onOrderUpdate);
  onOrderUpdateRef.current = onOrderUpdate;

  useEffect(() => {
    setOrder(initialOrder);
  }, [initialOrder]);

  useEffect(() => {
    const isTerminal =
      initialOrder.status === "DELIVERED" || initialOrder.status === "CANCELLED";
    if (isTerminal) {
      setStreamState("done");
      return;
    }

    consecutiveErrorsRef.current = 0;
    setStreamState("live");

    const es = new EventSource(
      `/api/orders/${encodeURIComponent(initialOrder.order_id)}/stream`
    );

    const handleStatus = (event: MessageEvent) => {
      try {
        const next = JSON.parse(event.data) as TrackOrderData;
        consecutiveErrorsRef.current = 0;
        setOrder(next);
        setStreamState(
          next.status === "DELIVERED" || next.status === "CANCELLED" ? "done" : "live"
        );
        onOrderUpdateRef.current?.(next);
      } catch {
        // Ignore malformed frame
      }
    };

    const handleDone = (event: MessageEvent) => {
      try {
        const finalOrder = JSON.parse(event.data) as TrackOrderData;
        setOrder(finalOrder);
        onOrderUpdateRef.current?.(finalOrder);
      } catch {
        // Ignore parse error on final frame
      }
      setStreamState("done");
      es.close();
    };

    const handleError = () => {
      // Do NOT close on normal 45s CONNECTING rotation!
      if (es.readyState === EventSource.CLOSED) {
        setStreamState("disconnected");
        es.close();
        return;
      }
      consecutiveErrorsRef.current += 1;
      if (consecutiveErrorsRef.current >= 5) {
        setStreamState("disconnected");
        es.close();
      }
    };

    es.addEventListener("order_status", handleStatus);
    es.addEventListener("done", handleDone);
    es.onerror = handleError;

    return () => {
      es.removeEventListener("order_status", handleStatus);
      es.removeEventListener("done", handleDone);
      es.close();
    };
  }, [initialOrder.order_id, initialOrder.status]);

  const handleCancel = async () => {
    setCancelling(true);
    setCancelError(null);
    try {
      const res = await fetch(
        `/api/orders/${encodeURIComponent(order.order_id)}/cancel`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ reason: "Cancelled from tracker" }),
        }
      );
      const body = await res.json();
      if (!res.ok || !body.ok) {
        setCancelError(body?.error?.message ?? "Couldn't cancel that order.");
        return;
      }
      setOrder((prev) => ({
        ...prev,
        status: "CANCELLED",
        cancellable: false,
        eta_minutes: null,
      }));
      setStreamState("done");
    } catch {
      setCancelError("Can't reach the server, so the order may not be cancelled. Refresh to check.");
    } finally {
      setCancelling(false);
    }
  };

  const currentIdx = STATUS_INDEX[order.status];
  const isCancelled = order.status === "CANCELLED";
  const isDelivered = order.status === "DELIVERED";

  return (
    <div className="rounded-2xl border border-stone-200 bg-white p-4 shadow-sm">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-mono text-xs font-semibold text-stone-900">
              {order.order_id}
            </span>
            <span
              className={
                isCancelled
                  ? "rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-semibold uppercase text-rose-700"
                  : isDelivered
                    ? "rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold uppercase text-emerald-700"
                    : "inline-flex items-center gap-1 rounded-full bg-orange-100 px-2 py-0.5 text-[10px] font-semibold uppercase text-orange-700"
              }
            >
              {!isCancelled && !isDelivered && streamState === "live" && (
                <span className="h-1.5 w-1.5 rounded-full bg-orange-500 animate-pulse" />
              )}
              {order.status.replace(/_/g, " ")}
            </span>
          </div>
          <p className="mt-1 text-sm font-medium text-stone-800 truncate">
            {order.restaurant_name}
          </p>
        </div>
        <div className="text-right shrink-0">
          <p className="text-sm font-semibold text-stone-900">
            ₹{order.grand_total_inr.toFixed(2)}
          </p>
          {order.eta_minutes !== null && !isCancelled && (
            <p className="mt-0.5 inline-flex items-center gap-1 text-[11px] text-stone-500">
              <Clock className="h-3 w-3" />
              {isDelivered ? "Delivered" : `${order.eta_minutes}m ETA`}
            </p>
          )}
        </div>
      </div>

      {!isCancelled ? (
        <div className="mt-3 flex items-center justify-between gap-1">
          {STEPS.map((step, idx) => {
            const done = idx <= currentIdx;
            const active = idx === currentIdx && !isDelivered;
            return (
              <div key={step.status} className="flex flex-1 flex-col items-center gap-1">
                <div className="flex w-full items-center">
                  {idx > 0 && (
                    <div
                      className={`h-0.5 flex-1 ${
                        idx <= currentIdx ? "bg-orange-500" : "bg-stone-200"
                      }`}
                    />
                  )}
                  <div
                    className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-semibold transition-colors ${
                      done
                        ? "bg-orange-500 text-white"
                        : "bg-stone-200 text-stone-500"
                    } ${active ? "ring-2 ring-orange-200" : ""}`}
                  >
                    {done ? <Check className="h-3 w-3" /> : idx + 1}
                  </div>
                  {idx < STEPS.length - 1 && (
                    <div
                      className={`h-0.5 flex-1 ${
                        idx < currentIdx ? "bg-orange-500" : "bg-stone-200"
                      }`}
                    />
                  )}
                </div>
                {!compact && (
                  <span
                    className={`text-[10px] leading-tight text-center ${
                      done ? "font-medium text-stone-800" : "text-stone-400"
                    }`}
                  >
                    {step.label}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="mt-3 flex items-center gap-2 rounded-xl bg-rose-50 px-3 py-2 text-xs text-rose-700 border border-rose-200/70">
          <XCircle className="h-4 w-4 shrink-0" />
          <span>Order cancelled · full refund recorded</span>
        </div>
      )}

      <div className="mt-3 flex items-center justify-between gap-2 text-[11px] text-stone-500">
        <span className="inline-flex items-center gap-1 truncate">
          <MapPin className="h-3 w-3 shrink-0" />
          <span className="truncate">{order.delivery_address}</span>
        </span>
        {order.cancellable && !isCancelled && !isDelivered && (
          <button
            type="button"
            onClick={handleCancel}
            disabled={cancelling}
            className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-60 transition-colors"
          >
            {cancelling ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <XCircle className="h-3 w-3" />
            )}
            Cancel Order
          </button>
        )}
      </div>

      {cancelError && (
        <p className="mt-2 text-[11px] text-rose-600">{cancelError}</p>
      )}
    </div>
  );
}
