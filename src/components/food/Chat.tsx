"use client";

import { useChat } from "ai/react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { InitialChatMessage, LanguageMode, PreferenceMemory, SerializedUserProfile, ToolTraceEntry, TrackOrderData, ViewCartData } from "@/components/types";
import type { CheckoutPrompt, OrderLimits } from "@/db/schema";
import { beforeBill, cartChanged, dishesIn, limitWords, whatIDid } from "@/lib/food/chat";
import { PHOTOS } from "@/lib/food/photos";
import { rupees, type Food } from "@/lib/food/pick";
import { logOut, newDemo } from "./account";
import { Pic } from "./Shell";
import { STEPS, useLiveOrder } from "./TrackOrder";
import { useVoice } from "./useVoice";

const IDEAS = [
  { say: "Something spicy and veg, up to ₹150 in total", label: "Spicy, veg, up to ₹150", photo: "Vada Pav" },
  { say: "Something sweet", label: "Something sweet", photo: "Gulab Jamun" },
  { say: "Something quick", label: "Something quick", photo: "Idli Sambar" },
];

/** What came back with one answer, besides its words. Kept under the id of the message it answers. */
interface Extra { traces: ToolTraceEntry[]; checkout?: CheckoutPrompt | null }
interface Tap { add?: { dish_id: string; restaurant_id: string; replace_cart?: boolean } }

interface Props {
  user: SerializedUserProfile;
  foods: Food[];
  usual: PreferenceMemory["usual"];
  initialCart: ViewCartData;
  sessionId: string | null;
  language: LanguageMode;
  limits: OrderLimits | null;
  before: InitialChatMessage[];
}

export function Chat({ user, foods, usual, initialCart, before, ...start }: Props) {
  const [session, setSession] = useState(start.sessionId);
  const [language, setLanguage] = useState(start.language);
  const [limits, setLimits] = useState(start.limits);
  const [cart, setCart] = useState<ViewCartData>(initialCart);
  const [cartBusy, setCartBusy] = useState(false);
  const [cartError, setCartError] = useState("");
  const [extras, setExtras] = useState<Record<string, Extra>>(() =>
    Object.fromEntries(before.flatMap((m, i) => m.role === "assistant" ? [[before[i - 1]?.id ?? "start", { traces: m.tool_calls, checkout: m.checkout }]] : [])));
  const [note, setNote] = useState("");
  const turn = useRef("start"); // the message being answered
  const replyTo = useRef(before.at(-1)?.role === "assistant" ? before.at(-1)!.id : null);
  const read = useRef(0); // how many stream events we have handled
  const field = useRef<HTMLInputElement>(null);
  const lastSaid = useRef<HTMLDivElement>(null);

  const { messages, input, setInput, append, setMessages, data, setData, isLoading, error } = useChat({
    api: "/api/chat",
    initialMessages: before.map(({ id, role, content }) => ({ id, role, content })),
    generateId: () => crypto.randomUUID(),
    experimental_prepareRequestBody: ({ messages: all, requestBody }) => {
      const last = all.at(-1)!;
      turn.current = last.id;
      return { session_id: session, language_mode: language, request_id: last.id, message: last.content, reply_to: replyTo.current, ...requestBody };
    },
    onFinish: (m) => voice.replies && voice.speak(m.content),
  });
  const voice = useVoice(language, (heard) => { setInput(heard); field.current?.focus(); });

  const refreshCart = useCallback(async () => {
    try {
      const res = await fetch("/api/cart", { cache: "no-store" });
      if (!res.ok) return;
      const body = await res.json();
      if (body?.ok && body.data) setCart(body.data as ViewCartData);
    } catch {
      // Keep showing the last cart if a background refresh fails.
    }
  }, []);

  const setCartQty = async (dishId: string, nextQty: number) => {
    setCartBusy(true);
    setCartError("");
    try {
      const url = `/api/cart/items/${encodeURIComponent(dishId)}`;
      const res = await fetch(url, nextQty <= 0
        ? { method: "DELETE", cache: "no-store" }
        : { method: "PATCH", cache: "no-store", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ quantity: nextQty }) });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body?.ok) {
        setCartError(body?.error?.message ?? "Couldn't update your cart right now.");
      } else {
        setCart(body.data as ViewCartData);
      }
    } catch {
      setCartError("Can't reach the server. Check your cart and try again.");
    } finally {
      setCartBusy(false);
    }
  };

  useEffect(() => {
    const onFocus = () => void refreshCart();
    const onVisible = () => { if (document.visibilityState === "visible") void refreshCart(); };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refreshCart]);

  // The server sends what it did, the bill and the limits next to the words.
  useEffect(() => {
    let shouldReloadCart = false;
    for (const item of (data ?? []).slice(read.current) as unknown as Array<Record<string, unknown> & { type: string }>) {
      const id = turn.current;
      const update = (change: (old: Extra) => Extra) => setExtras((all) => ({ ...all, [id]: change(all[id] ?? { traces: [] }) }));
      if (item.type === "session") setSession(item.session_id as string);
      if (item.type === "tool_trace") {
        const trace = item.trace as ToolTraceEntry;
        update((old) => ({ ...old, traces: [...old.traces, trace] }));
        if (cartChanged(trace)) shouldReloadCart = true;
      }
      if (item.type === "checkout" || item.type === "meta") {
        update((old) => ({ ...old, checkout: item.checkout as CheckoutPrompt | null }));
        shouldReloadCart = true;
      }
      if (item.type === "meta") {
        replyTo.current = item.answer_id as string;
        setLimits(item.order_limits as OrderLimits | null);
      }
    }
    read.current = data?.length ?? 0;
    if (shouldReloadCart) void refreshCart();
  }, [data, refreshCart]);

  // Keep what you just said at the top, with the answer under it.
  useEffect(() => {
    const el = lastSaid.current;
    if (el) scrollTo({ top: el.getBoundingClientRect().top + scrollY - 110 });
  }, [messages.length, isLoading]);

  const send = (text: string, tap: Tap = {}) => {
    if (isLoading || !text.trim()) return;
    setInput(""); setNote("");
    void append({ role: "user", content: text.trim() }, { body: tap });
  };
  const add = (f: Food, replace = false) =>
    send(`${replace ? "Switch to" : "Add"} ${f.name}`, { add: { dish_id: f.id, restaurant_id: f.restaurantId, replace_cart: replace } });
  const newChat = () => {
    setMessages([]); setData(undefined); setExtras({}); setLimits(null); setSession(null); setInput(""); setNote("");
    read.current = 0; replyTo.current = null; voice.stop();
    scrollTo(0, 0); field.current?.focus();
  };
  const pickLanguage = (next: LanguageMode) => {
    setLanguage(next);
    // If saving fails, the next message sends the language again.
    if (session) void fetch("/api/chat", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ session_id: session, language_mode: next }) }).catch(() => {});
  };
  const startDemo = async () => { if (!(await newDemo("/chat"))) setNote("Couldn't start a new demo. Try again in a minute."); };

  // Work out what each answer shows.
  const ids: string[] = [];
  let food: Food[] = [];
  const talk = messages.map((m, i) => {
    if (m.role === "user") return { m, dishes: [] as Food[] };
    const extra = extras[messages[i - 1]?.id ?? "start"] ?? { traces: [] };
    ids.unshift(...extra.traces.flatMap((t) => t.dish_ids ?? []));
    const orderId = extra.traces.some((t) => t.tool_name === "place_order" && t.ok) ? m.content.match(/ORD-[a-f0-9]{8}/i)?.[0] : undefined;
    const dishes = extra.checkout || orderId ? [] : dishesIn(m.content, ids, foods);
    if (dishes.length) food = dishes;
    return { m, extra, orderId, dishes };
  });
  const lastUser = messages.findLastIndex((m) => m.role === "user");
  const rules = limitWords(user, limits);
  const waiting = isLoading && !messages.at(-1)?.content.trim() || isLoading && messages.at(-1)?.role === "user";
  const waitingDid = waiting && lastUser >= 0 ? whatIDid(extras[messages[lastUser].id]?.traces ?? []) : [];

  const box = (
    <form className="say" onSubmit={(e: FormEvent) => { e.preventDefault(); send(input); }}>
      {rules && <p className="limits">Your limits: {rules}</p>}
      <input ref={field} value={input} onChange={(e) => setInput(e.target.value)} maxLength={2000} aria-label="Message" autoComplete="off" placeholder={language === "hinglish" ? "Kya khaana hai?" : "Tell me what you want"} />
      {voice.canListen && <button type="button" className="btn second speak" aria-pressed={voice.listening} onClick={voice.listen}>{voice.listening ? "Stop" : "Speak"}</button>}
      <button className="btn send" disabled={isLoading}>Send</button>
    </form>
  );
  const settings = (
    <div className="more settings">
      {messages.length > 0 && <button type="button" className="link" disabled={isLoading} onClick={newChat}>New chat</button>}
      <label>Reply in <select value={language} onChange={(e) => pickLanguage(e.target.value as LanguageMode)}><option value="auto">my language</option><option value="en">English</option><option value="hinglish">Hinglish</option></select></label>
      {voice.canSpeak && <button type="button" className="link" aria-pressed={voice.replies} onClick={voice.toggleReplies}>{voice.replies ? "Stop reading aloud" : "Read replies aloud"}</button>}
      <Link className="link" href="/profile">Profile</Link>
      {user.is_eval && <button type="button" className="link" disabled={isLoading} onClick={startDemo}>Start a new demo</button>}
      <button type="button" className="link" onClick={() => logOut()}>Log out</button>
    </div>
  );

  if (!messages.length) return (
    <main className="main chat-start">
      <h1 className="center">{language === "hinglish" ? "Kya khaana hai?" : "What do you feel like?"}</h1>
      <p className="lead center">Say it your way. I&apos;ll find it, and I won&apos;t order until you say yes.</p>
      {box}
      {note && <p className="lead center" role="alert"><b>{note}</b></p>}
      <div className="answers">
        {IDEAS.map((i) => <button type="button" key={i.label} onClick={() => send(i.say)}><Pic src={PHOTOS[i.photo].img} alt="" /><span>{i.label}</span></button>)}
      </div>
      {usual && <p className="center"><button type="button" className="link" onClick={() => send(`Add ${usual.dish_name}`, { add: usual })}>Your usual: {usual.dish_name} from {usual.restaurant_name}, {rupees(foods.find((f) => f.id === usual.dish_id)?.price ?? usual.unit_price_inr)}</button></p>}
      {settings}
    </main>
  );

  return (
    <main className="main chatting split">
      <h1 className="sr-only">Chat</h1>
      <div className="side">
        <div className="talk" role="log">
          {talk.map(({ m, extra, orderId, dishes }, i) => {
            if (m.role === "user") return <div key={m.id} className="you" ref={i === lastUser ? lastSaid : undefined}><p><span className="sr-only">You: </span>{m.content}</p></div>;
            if (!m.content.trim() && !extra?.checkout) return null;
            const working = i === messages.length - 1 && isLoading;
            const last = i === messages.length - 1 && !isLoading;
            return <Answer key={m.id} text={m.content} extra={extra!} orderId={orderId} dishes={dishes} foods={foods} last={last} working={working} busy={isLoading} add={add} send={send} />;
          })}
          {waiting && (
            <div className="genie">
              <p className="big">Looking at the menu</p>
              {waitingDid.length > 0 && (
                <details open>
                  <summary>Working on it</summary>
                  <ul>{waitingDid.map((d) => <li key={d}>{d}</li>)}</ul>
                </details>
              )}
            </div>
          )}
          {error && !isLoading && <p className="lead" role="alert"><b>{problem(error)}</b></p>}
          {note && <p className="lead" role="alert"><b>{note}</b></p>}
        </div>
        {box}
        {settings}
      </div>
      <aside aria-label="Cart and food">
        <LiveCart cart={cart} bare={!food.length} busy={cartBusy} error={cartError} onQty={setCartQty} />
        {food.length > 0 && <Dishes list={food} busy={isLoading} add={add} />}
      </aside>
    </main>
  );
}

function problem(error: Error): string {
  try { return JSON.parse(error.message).error.message; } catch { /* not our error format */ }
  return /fetch|network/i.test(error.message) ? "Can't reach the server. Check your cart and orders before you try again." : error.message;
}

function Answer({ text, extra, orderId, dishes, foods, last, working, busy, add, send }: {
  text: string; extra: Extra; orderId?: string; dishes: Food[]; foods: Food[]; last: boolean; working: boolean; busy: boolean;
  add: (f: Food, replace?: boolean) => void; send: (text: string) => void;
}) {
  const { traces, checkout } = extra;
  const sure = checkout?.step === 2;
  const bill = sure ? undefined : checkout?.bill;
  const words = orderId ? "Done, it's ordered." : sure ? "This is over ₹2,000. Are you sure?" : bill ? beforeBill(text, bill) || "Here's your bill. Shall I order it?" : text;
  const did = whatIDid(traces);
  const mixed = traces.find((t) => t.tool_name === "add_to_cart" && t.error_code === "MIXED_RESTAURANT_CART");
  const other = mixed && foods.find((f) => f.id === mixed.args.dish_id);
  return (
    <div className="genie">
      <p className={words.length <= 170 && !words.includes("\n") ? "big" : "long"}><span className="sr-only">Genie: </span>{bold(words)}</p>
      {did.length > 0 && (
        <details key={working ? "working" : "done"} open={working}>
          <summary>{working ? "Working on it" : "What I did"}</summary>
          <ul>{did.map((d) => <li key={d}>{d}</li>)}</ul>
        </details>
      )}
      {dishes.length > 0 && <Dishes list={dishes} busy={busy} add={add} />}
      {bill && (
        <div className="bill" role="group" aria-label="Bill">
          {bill.items.map((i) => <p key={i.name}><span>{i.quantity} {i.name}</span><span>{rupees(i.total)}</span></p>)}
          <p><span>Delivery</span><span>{rupees(bill.delivery)}</span></p>
          <p><span>GST, 5%</span><span>{rupees(bill.tax)}</span></p>
          <p className="sum"><span>To pay</span><span>{rupees(bill.total)}</span></p>
          <p><span>From <b>{bill.place}</b> to <b>{bill.address}</b></span></p>
        </div>
      )}
      {checkout && last && <button type="button" className="btn" onClick={() => send(sure ? "I confirm the final order" : "Yes, order it")}>{sure ? "Yes, order" : "Order"} for {rupees(checkout.totalPaise / 100)}</button>}
      {other && last && <button type="button" className="btn" onClick={() => add(other, true)}>Switch to {other.name}</button>}
      {orderId && <OrderNow id={orderId} />}
    </div>
  );
}

/** The model sometimes writes **bold**. */
const bold = (text: string): ReactNode[] =>
  text.split(/\*\*([^*\n]+)\*\*/g).map((part, i) => (i % 2 ? <b key={i}>{part}</b> : part));

function LiveCart({ cart, bare, busy, error, onQty }: {
  cart: ViewCartData; bare: boolean; busy: boolean; error: string;
  onQty: (dishId: string, nextQty: number) => void;
}) {
  return (
    <div className={bare ? "chat-cart-wrap bare" : "chat-cart-wrap"} role="region" aria-label="Your cart">
      <div className="cart-head">
        <h2>Your cart</h2>
        <Link className="link" href="/cart">Go to cart</Link>
      </div>
      {cart.empty || !cart.items.length ? (
        <p className="cart-empty">Your cart is empty.</p>
      ) : (
        <>
          {cart.items.map((item) => (
            <div key={item.dish_id} className="cart-item">
              <span>{item.name}</span>
              <div className="cart-item-right">
                <div className="count" role="group" aria-label={`How many ${item.name}`}>
                  <button type="button" disabled={busy} onClick={() => onQty(item.dish_id, item.quantity - 1)} aria-label={`One less ${item.name}`}>&minus;</button>
                  <b aria-live="polite">{item.quantity}</b>
                  <button type="button" disabled={busy || item.quantity >= 20} onClick={() => onQty(item.dish_id, item.quantity + 1)} aria-label={`One more ${item.name}`}>+</button>
                </div>
                <span>{rupees(item.line_total_inr)}</span>
              </div>
            </div>
          ))}
          <div className="bill" role="group" aria-label="Bill">
            <p><span>Delivery</span><span>{rupees(cart.pricing.delivery_fee_inr)}</span></p>
            <p><span>GST, 5%</span><span>{rupees(cart.pricing.taxes_inr)}</span></p>
            <p className="sum"><span>To pay</span><span>{rupees(cart.pricing.grand_total_inr)}</span></p>
          </div>
        </>
      )}
      {error && <p className="cart-empty" role="alert">{error}</p>}
    </div>
  );
}

function Dishes({ list, busy, add }: { list: Food[]; busy: boolean; add: (f: Food) => void }) {
  return (
    <div className={list.length > 3 ? `dishes many n${list.length}` : `dishes n${list.length}`}>
      {list.map((f) => {
        const photo = PHOTOS[f.base];
        return (
          <article key={f.id} style={{ ["--s" as string]: photo?.shape ?? 1.4 }}>
            {photo && <Pic src={photo.img} alt={f.base} />}
            <div>
              <div className="name"><span>{f.name}</span><span>{rupees(f.price)}</span></div>
              <p className="facts">{f.minutes} min · ★ {f.rating.toFixed(1)} · {f.km} km away</p>
              <p>{f.place}</p>
              <button type="button" className="btn" disabled={busy} onClick={() => add(f)} aria-label={`Add ${f.name} to cart`}>Add to cart</button>
            </div>
          </article>
        );
      })}
    </div>
  );
}

/** Where the order is right now, kept up to date while you chat. */
function OrderNow({ id }: { id: string }) {
  const [order, setOrder] = useState<TrackOrderData | null>(null);
  useEffect(() => {
    fetch(`/api/orders/${encodeURIComponent(id)}`, { cache: "no-store" }).then((r) => r.json()).then((b) => b.ok && setOrder(b.data)).catch(() => {});
  }, [id]);
  return <>{order && <LiveBar start={order} />}<Link className="link" href={`/order/${id}`}>See your order</Link></>;
}

function LiveBar({ start }: { start: TrackOrderData }) {
  const { order } = useLiveOrder(start);
  const step = STEPS.findIndex((s) => s.status === order.status);
  if (step < 0) return <p className="lead"><b>This order was cancelled.</b></p>;
  return (
    <div className="now">
      <div className="bar" role="img" aria-label={`Step ${step + 1} of 5, ${STEPS[step].name}`}>{STEPS.map((s, i) => <i key={s.status} className={i <= step ? "on" : ""} />)}</div>
      <p><b>{STEPS[step].words}.</b>{order.eta_minutes ? ` About ${order.eta_minutes} minutes to go.` : ""}</p>
    </div>
  );
}
