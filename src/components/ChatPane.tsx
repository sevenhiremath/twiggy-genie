"use client";

import { useEffect, useRef, useState } from "react";
import { useChat } from "ai/react";
import Link from "next/link";
import { Bowl } from "./Bowl";
import { DEMO_USER_EMAIL, DEMO_USER_PASSWORD } from "@/lib/constants";
import {
  Bot,
  History,
  Loader2,
  LogOut,
  PlusCircle,
  Send,
  Settings2,
  ShoppingBag, RotateCcw,
} from "lucide-react";
import { OrderTrackerCard } from "./OrderTrackerCard";
import { SuggestionChips } from "./SuggestionChips";
import { ToolCallTrace } from "./ToolCallTrace";
import type {
  InitialChatMessage,
  LanguageMode,
  PreferenceMemory,
  SerializedUserProfile,
  ToolTraceEntry,
  TrackOrderData,
} from "./types";

interface ChatPaneProps {
  openCart: () => void;
  cartCount: number;
  user: SerializedUserProfile;
  memory: PreferenceMemory;
  initialSessionId: string | null;
  initialLanguageMode: LanguageMode;
  initialMessages: InitialChatMessage[];
  mealSlotLabel: string;
  mealSlotHint: string;
  ordersById: Map<string, TrackOrderData>;
  onCartSync: () => void;
  onOrderMutation: (orderId: string) => void;
  onOrderUpdate: (order: TrackOrderData) => void;
}

const MUTATING_OR_SYNC_TOOLS = new Set([
  "add_to_cart",
  "preview_order",
  "place_order",
  "cancel_order",
]);

interface StreamDataEvent {
  type?: string;
  session_id?: string;
  trace?: ToolTraceEntry;
  answer_id?: string;
  checkout?: InitialChatMessage["checkout"];
  placed_order_id?: string | null;
  cancelled_order_id?: string | null;
  did_mutate_cart?: boolean;
}

function renderInlineBold(text: string) {
  const parts = text.split(/(\*\*[^*\n]+?\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return (
        <strong key={idx} className="font-semibold text-stone-950">
          {part.slice(2, -2)}
        </strong>
      );
    }
    return part;
  });
}

export function ChatPane({
  user,
  memory,
  initialSessionId,
  initialLanguageMode,
  initialMessages,
  mealSlotLabel,
  openCart, cartCount,
  ordersById,
  onCartSync,
  onOrderMutation,
  onOrderUpdate,
}: ChatPaneProps) {
  const [resetting, setResetting] = useState(false);
  const [resetError, setResetError] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const resetDemo = async () => {
    setResetting(true);
    try {
      const response = await fetch("/api/auth/login", { method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: DEMO_USER_EMAIL, password: DEMO_USER_PASSWORD }) });
      if (!response.ok) throw Error();
      window.location.replace("/");
    } catch { setResetError(true); setResetting(false); }
  };
  const latest = initialMessages.at(-1);
  const [checkout, setCheckout] = useState(latest?.checkout);
  const replyTo = useRef(latest?.role === "assistant" ? latest.id : null);
  const [sessionId, setSessionId] = useState<string | null>(initialSessionId);
  const [languageMode, setLanguageMode] = useState<LanguageMode>(initialLanguageMode);
  const [tracesByMessageId, setTracesByMessageId] = useState<Record<string, ToolTraceEntry[]>>(() => {
    const map: Record<string, ToolTraceEntry[]> = {};
    for (const m of initialMessages) {
      if (m.role === "assistant" && m.tool_calls.length > 0) {
        map[m.id] = m.tool_calls;
      }
    }
    return map;
  });
  const [liveOrderIdsByMessageId, setLiveOrderIdsByMessageId] = useState<Record<string, string>>({});
  const [pendingTraces, setPendingTraces] = useState<ToolTraceEntry[]>([]);
  const pendingTracesRef = useRef<ToolTraceEntry[]>([]);
  const pendingOrderIdRef = useRef<string | null>(null);
  const lastFinishedAssistantIdRef = useRef<string | null>(null);
  const processedDataCountRef = useRef(0);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);

  const {
    messages,
    input,
    setInput, handleInputChange,
    handleSubmit,
    append,
    setMessages,
    data,
    isLoading,
    error,
    setData,
  } = useChat({
    api: "/api/chat",
    initialMessages: initialMessages.map((m) => ({
      id: m.id,
      role: m.role,
      content: m.content,
    })),
    generateId: () => crypto.randomUUID(),
    experimental_prepareRequestBody: ({ messages }) => ({
      session_id: sessionId, language_mode: languageMode,
      request_id: messages.at(-1)?.id, message: messages.at(-1)?.content, reply_to: replyTo.current,
    }),
    onResponse: () => {
      setCheckout(null);
      lastFinishedAssistantIdRef.current = null;
      pendingOrderIdRef.current = null;
    },
    onFinish: (finishedMsg) => {
      lastFinishedAssistantIdRef.current = finishedMsg.id;
      if (pendingTracesRef.current.length > 0) {
        const snapshot = [...pendingTracesRef.current];
        setTracesByMessageId((prev) => ({ ...prev, [finishedMsg.id]: snapshot }));
        pendingTracesRef.current = [];
        setPendingTraces([]);
      }
      if (pendingOrderIdRef.current) {
        const ordId = pendingOrderIdRef.current;
        setLiveOrderIdsByMessageId((prev) => ({ ...prev, [finishedMsg.id]: ordId }));
        pendingOrderIdRef.current = null;
      }
      onCartSync();
    },
    onError: () => {
      pendingTracesRef.current = [];
      setPendingTraces([]);
      pendingOrderIdRef.current = null;
      lastFinishedAssistantIdRef.current = null;
      setMessages((prev) => {
        const next = [...prev];
        while (
          next.length > 0 &&
          next[next.length - 1].role === "assistant" &&
          !next[next.length - 1].content.trim()
        ) {
          next.pop();
        }
        return next;
      });
    },
  });

  // Process incremental data stream frames (session, tool_trace, meta).
  useEffect(() => {
    if (!data || data.length === 0) return;
    if (data.length <= processedDataCountRef.current) return;

    const slice = data.slice(processedDataCountRef.current);
    processedDataCountRef.current = data.length;

    let shouldSyncCart = false;
    for (const rawItem of slice) {
      if (!rawItem || typeof rawItem !== "object") continue;
      const item = rawItem as StreamDataEvent;

      if (item.type === "session" && typeof item.session_id === "string") {
        setSessionId(item.session_id);
      } else if (item.type === "tool_trace" && item.trace) {
        pendingTracesRef.current = [...pendingTracesRef.current, item.trace];
        setPendingTraces(pendingTracesRef.current);
        if (MUTATING_OR_SYNC_TOOLS.has(item.trace.tool_name) && item.trace.ok) {
          shouldSyncCart = true;
        }
      } else if (item.type === "meta") {
        if (item.session_id) setSessionId(item.session_id);
        replyTo.current = item.answer_id ?? null;
        setCheckout(item.checkout);
        if (item.did_mutate_cart) shouldSyncCart = true;
        if (item.placed_order_id) {
          const orderId = item.placed_order_id;
          const finishedId = lastFinishedAssistantIdRef.current;
          if (finishedId) {
            setLiveOrderIdsByMessageId((prev) => ({ ...prev, [finishedId]: orderId }));
            pendingOrderIdRef.current = null;
          } else {
            pendingOrderIdRef.current = orderId;
          }
          onOrderMutation(orderId);
        }
        if (item.cancelled_order_id) {
          onOrderMutation(item.cancelled_order_id);
        }
      }
    }

    if (shouldSyncCart) {
      onCartSync();
    }
  }, [data, onCartSync, onOrderMutation]);

  useEffect(() => {
    if (messages.length) scrollEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length, pendingTraces.length, isLoading]);

  const handleLanguageModeChange = (nextMode: LanguageMode) => {
    setLanguageMode(nextMode);
    if (sessionId) {
      void fetch("/api/chat", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ session_id: sessionId, language_mode: nextMode }),
      }).catch(() => {
        // Ignore transient persistence error; next POST /api/chat also sends language_mode.
      });
    }
  };

  const handleNewChat = () => {
    setInput("");
    setSessionId(null);
    replyTo.current = null;
    setCheckout(null);
    setMessages([]);
    setTracesByMessageId({});
    setLiveOrderIdsByMessageId({});
    pendingTracesRef.current = [];
    pendingOrderIdRef.current = null;
    lastFinishedAssistantIdRef.current = null;
    setPendingTraces([]);
    processedDataCountRef.current = 0;
    setData?.([]);
  };

  const handleLogout = async () => {
    await fetch("/api/auth/logout", { method: "POST" });
    window.location.replace("/login");
  };

  const composer = (
      <form
        onSubmit={handleSubmit}
        className="composer"
      >
        <div className="mx-auto flex max-w-3xl items-center gap-2 rounded-2xl border border-stone-200 bg-stone-50 p-1.5 focus-within:border-orange-400 focus-within:ring-2 focus-within:ring-orange-100">
          <input
            type="text" ref={field} aria-label="Message Genie"
            value={input}
            onChange={handleInputChange}
            placeholder={
              languageMode === "hinglish"
                ? "Kya mangwana hai?"
                : "Try “masala dosa under ₹250”"
            }
            className="flex-1 bg-transparent px-3 py-2 text-sm text-stone-900 placeholder:text-stone-400 focus:outline-none"
            disabled={isLoading}
          />
          <button
            type="submit"
            disabled={isLoading || !input.trim()}
            className="inline-flex h-9 items-center justify-center gap-1.5 rounded-xl bg-orange-600 px-4 text-xs font-semibold text-white hover:bg-orange-700 disabled:opacity-50 transition-colors"
          >
            {isLoading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Send className="h-3.5 w-3.5" />
            )}
            <span className="sr-only">Send</span>
          </button>
        </div>
      </form>
  );
  const lastMessage = messages[messages.length - 1];
  const showPendingOnNewBubble = isLoading && lastMessage?.role === "user";

  return (
    <section className="chat">
      <header>
        <div className="brand"><Bowl/>Twiggy Genie</div>
        <span className="location">{user.is_eval ? "Demo" : user.city}</span>
        <nav>
          <button title="Start new chat" disabled={isLoading || resetting} onClick={handleNewChat}><PlusCircle/> <span>New chat</span></button>
          {user.is_eval && <button title="Reset demo" disabled={isLoading || resetting} onClick={resetDemo}><RotateCcw/> <span>Reset demo</span></button>}
          <Link href="/profile" title="Profile"><Settings2/></Link>
          <button onClick={handleLogout} title="Log out"><LogOut/></button>
          <button className="cart-link" onClick={openCart}><ShoppingBag/> Cart {cartCount || ""}</button>
        </nav>
      </header>
      {resetError && <p role="alert">Couldn’t reset the demo. Try again in a minute.</p>}
      <div className={messages.length ? "thread space-y-4" : "start"}>
        {messages.length === 0 ? (
          <div className="welcome">
            <h1>{languageMode === "hinglish" ? "Kya khaana hai?" : "What would you like to eat?"}</h1>
            <p>{user.city} <b>·</b> <span className="capitalize">{user.diet}</span>
              {user.allergens.length > 0 && <> <b>·</b> No {user.allergens.join(", ")}</>}
              {user.default_budget_inr !== null && <> <b>·</b> Up to ₹{user.default_budget_inr.toLocaleString("en-IN")}</>}</p>
            {composer}
            {memory.usual && memory.usual_prompt && (
              <div className="rounded-2xl border border-orange-200 bg-orange-50/70 p-4 flex items-center justify-between gap-3">
                <div className="flex items-start gap-2.5 min-w-0">
                  <History className="h-4 w-4 text-orange-600 mt-0.5 shrink-0" />
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-stone-900">
                      {memory.usual_prompt}
                    </p>
                    <p className="text-[11px] text-stone-600 truncate">
                      {memory.usual.dish_name} · ₹{memory.usual.unit_price_inr} · ordered{" "}
                      {memory.usual.order_count}x
                      {memory.average_spice_level !== null
                        ? ` · avg spice ${memory.average_spice_level}/5`
                        : ""}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    void append({
                      role: "user",
                      content: `Order my usual: ${memory.usual!.dish_name} from ${memory.usual!.restaurant_name}`,
                    })
                  }
                  className="shrink-0 rounded-xl bg-orange-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-orange-700 transition-colors"
                >
                  Reorder
                </button>
              </div>
            )}

            <h2>{languageMode === "hinglish" ? "Kuch ideas" : "Quick picks"}</h2>
            <SuggestionChips
              mode="chips"
              languageMode={languageMode}
              onLanguageModeChange={handleLanguageModeChange}
              fallbackMealSlotLabel={mealSlotLabel}
              onSelectPrompt={(prompt) => { setInput(prompt); field.current?.focus(); }}
            />
          </div>
        ) : (
          messages.map((msg, idx) => {
            const isUser = msg.role === "user";
            const isLastAssistant = !isUser && idx === messages.length - 1;
            const hasContent = msg.content.trim().length > 0;
            const attachedTraces =
              tracesByMessageId[msg.id] ??
              (isLastAssistant && isLoading ? pendingTraces : []);
            const attachedOrderId = liveOrderIdsByMessageId[msg.id];
            const attachedOrder = attachedOrderId
              ? ordersById.get(attachedOrderId)
              : undefined;

            if (
              !isUser &&
              !hasContent &&
              attachedTraces.length === 0 &&
              !attachedOrder &&
              !(isLastAssistant && isLoading)
            ) {
              return null;
            }

            return (
              <div
                key={msg.id}
                className={`flex gap-2.5 ${isUser ? "justify-end" : "justify-start"}`}
              >
                {!isUser && (
                  <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-orange-100 text-orange-700 mt-0.5">
                    <Bot className="h-4 w-4" />
                  </div>
                )}
                <div className={`max-w-[82%] ${isUser ? "items-end" : "items-start"}`}>
                  {!isUser && attachedTraces.length > 0 && (
                    <ToolCallTrace traces={attachedTraces} />
                  )}
                  {hasContent ? (
                    <div
                      className={`rounded-2xl px-4 py-2.5 text-sm leading-relaxed whitespace-pre-wrap ${
                        isUser
                          ? "bg-stone-900 text-white"
                          : "bg-stone-100 text-stone-900 border border-stone-200/70"
                      }`}
                    >
                      {isUser ? msg.content : renderInlineBold(msg.content)}
                    </div>
                  ) : !isUser && isLastAssistant && isLoading ? (
                    <div className="inline-flex items-center gap-2 rounded-2xl border border-stone-200/70 bg-stone-100 px-4 py-2.5 text-xs text-stone-600">
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-orange-600" />
                      <span>Checking the menu…</span>
                    </div>
                  ) : null}
                  {attachedOrder && (
                    <div className="mt-2.5">
                      <OrderTrackerCard
                        initialOrder={attachedOrder}
                        onOrderUpdate={onOrderUpdate}
                      />
                    </div>
                  )}
                </div>
              </div>
            );
          })
        )}

        {showPendingOnNewBubble && (
          <div className="flex gap-2.5 justify-start">
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-orange-100 text-orange-700 mt-0.5">
              <Bot className="h-4 w-4" />
            </div>
            <div className="max-w-[82%]">
              {pendingTraces.length > 0 && <ToolCallTrace traces={pendingTraces} />}
              <div className="inline-flex items-center gap-2 rounded-2xl border border-stone-200/70 bg-stone-100 px-4 py-2.5 text-xs text-stone-600">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-orange-600" />
                <span>Checking the menu…</span>
              </div>
            </div>
          </div>
        )}

        {error && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700">
            {error.message || "Something went wrong while talking to Genie."}
          </div>
        )}

        <div ref={scrollEndRef} />
      </div>

      {checkout && !isLoading && (
        <div className="flex justify-center px-4 py-2">
          <button type="button" className="rounded-xl bg-orange-600 px-4 py-2 text-sm font-semibold text-white hover:bg-orange-700"
            onClick={() => void append({ role: "user", content: checkout.step === 2 ? "I confirm the final order" : "Confirm" })}>
            {checkout.highValue ? `Confirm ${checkout.step} of 2` : "Place order"} · ₹{(checkout.totalPaise / 100).toFixed(2)}
          </button>
        </div>
      )}
      {messages.length > 0 && composer}
      <footer><SuggestionChips mode="controls" languageMode={languageMode}
        onLanguageModeChange={handleLanguageModeChange} fallbackMealSlotLabel={mealSlotLabel}/></footer>
    </section>
  );
}
