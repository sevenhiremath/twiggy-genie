"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { PHOTOS } from "@/lib/food/photos";
import type { Food, Wants } from "@/lib/food/pick";
import { OneDish } from "./OneDish";
import { OrderButton } from "./OrderButton";
import { Pic } from "./Shell";

type Answer = { say: string; photo: string; wants: Wants; done?: boolean };
type Question = { q: string; answers: Answer[] };

/** Up to three questions. People who only eat veg skip the second one. */
const questions = (vegOnly: boolean): Question[] => [
  { q: "How hungry are you?", answers: [
    { say: "Just a snack", photo: "Bhel Puri", wants: { type: "snack" } },
    { say: "Proper meal", photo: vegOnly ? "Dal Makhani" : "Butter Chicken", wants: { type: "meal" } },
    { say: "Something sweet", photo: "Gulab Jamun", wants: { type: "sweet" } },
  ] },
  ...(vegOnly ? [] : [{ q: "Veg or anything?", answers: [
    { say: "Veg only", photo: "Chole Bhature", wants: { diet: "veg" } },
    { say: "Anything", photo: "Masala Dosa", wants: {} },
    { say: "Surprise me", photo: "Pani Puri", wants: { surprise: true }, done: true },
  ] } satisfies Question]),
  { q: "How much do you want to spend?", answers: [
    { say: "Under ₹100", photo: "Vada Pav", wants: { maxToPay: 100 } },
    { say: "Under ₹150", photo: "Rasmalai", wants: { maxToPay: 150 } },
    { say: "Doesn't matter", photo: vegOnly ? "Masala Dosa" : "Dal Makhani", wants: {} },
  ] },
];

export function AskGenie({ vegOnly }: { vegOnly: boolean }) {
  const router = useRouter();
  const ask = questions(vegOnly);
  const [history, setHistory] = useState<Wants[]>([{}]); // what we know after each question
  const [pick, setPick] = useState<{ food: Food; message: string; wants: Wants; byRules: boolean } | null>(null);
  const [seen, setSeen] = useState<string[]>([]);
  const [text, setText] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const step = history.length - 1;
  const known = history[step];

  const find = async (wants: Wants, typed?: string, skip = seen) => {
    setBusy(true); setNote("");
    try {
      const res = await fetch("/api/pick", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ wants, text: typed, seen: skip }),
      });
      const body = await res.json();
      if (!body.ok) setNote(body.error?.message ?? "That didn't work. Please try again.");
      else if (!body.data.food) setNote(body.data.message);
      else {
        setPick({ ...body.data, byRules: body.data.readBy === "rules" });
        // Start over once every dish has been shown.
        setSeen(skip.includes(body.data.food.id) ? [body.data.food.id] : [...skip, body.data.food.id]);
        setText("");
        scrollTo(0, 0);
      }
    } catch {
      setNote("Can't reach the server. Check your connection and try again.");
    }
    setBusy(false);
  };

  const answer = (a: Answer) => {
    const wants = { ...known, ...a.wants };
    if (a.done || step === ask.length - 1) return find(wants);
    setNote("");
    setHistory([...history, wants]);
  };
  const again = () => { setHistory([{}]); setPick(null); setSeen([]); setNote(""); setText(""); };
  const say = (e: FormEvent) => {
    e.preventDefault();
    const typed = text.trim();
    if (typed) router.push(`/?q=${encodeURIComponent(typed)}`);
  };

  return (
    <main className={busy ? "main busy" : "main"} aria-busy={busy}>
      <div aria-live="polite">
        {pick ? (
          <OneDish food={pick.food} text={pick.message}>
            <OrderButton key={pick.food.id} dish={pick.food} />
            <button type="button" className="btn second" onClick={() => find(pick.wants)}>Show me another</button>
            <button type="button" className="link" onClick={again}>Start again</button>
          </OneDish>
        ) : (
          <>
            <h1 className="center">{ask[step].q}</h1>
            {!note && <p className="sub">{ask.length - step === 1 ? "Last question" : `${ask.length - step} quick taps`}</p>}
          </>
        )}
        {note && <p className="sub" role="alert">{note}</p>}
      </div>
      {!pick && (
        <>
          <div className="answers">
            {ask[step].answers.map((a) => (
              <button type="button" key={a.say} onClick={() => answer(a)}><Pic src={PHOTOS[a.photo].img} alt="" /><span>{a.say}</span></button>
            ))}
          </div>
          <div className="links">
            {step > 0 && <button type="button" className="link" onClick={() => { setHistory(history.slice(0, -1)); setNote(""); }}>Back</button>}
            <button type="button" className="link" onClick={() => find({ ...known, surprise: true })}>Just pick for me</button>
          </div>
        </>
      )}
      <form className="say" onSubmit={say}>
        <input value={text} onChange={(e) => setText(e.target.value)} maxLength={300} aria-label="Say what you want in your own words" placeholder={pick ? "Or change it: under 200" : "Or type it: spicy, veg"} />
        <button className="btn" disabled={busy}>{busy ? "Looking" : "Ask"}</button>
      </form>
      {pick?.byRules && <p className="sub">The AI isn&apos;t connected right now, so I matched your words instead.</p>}
    </main>
  );
}
