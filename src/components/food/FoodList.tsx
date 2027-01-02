"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { browse, KINDS } from "@/lib/food/browse";
import { hearByRules, withLimits, type Heard } from "@/lib/food/heard";
import { PHOTOS } from "@/lib/food/photos";
import { typeOf, type Food } from "@/lib/food/pick";
import { newDemo } from "./account";
import { Pic } from "./Shell";

const EMPTY = { price: "", min: "", stars: "", veg: false, sort: "" };
const PAGE = 24;
/** A search goes through everything, so its results are grouped. */
const GROUPS = [["meal", "Meals"], ["snack", "Snacks"], ["sweet", "Something sweet"]];

/** Name and price stand out. Minutes and distance sit on the photo, or under the name when there's no photo. */
export function Dish({ f }: { f: Food }) {
  const photo = PHOTOS[f.base];
  const near = `${f.minutes} min · ${f.km} km`;
  return (
    <Link href={`/dish/${f.id}`}>
      {photo && <span className="photo"><Pic src={photo.img} alt="" /><span className="tag">{near}</span></span>}
      <span className="name"><span>{f.name}</span><span className="rs">₹{f.price}</span></span>
      <span className="about">{!photo && `${near} · `}★ {f.rating.toFixed(1)} · {f.place}</span>
    </Link>
  );
}

export function FoodList({ foods, signedIn }: { foods: Food[]; signedIn: boolean }) {
  const params = useSearchParams();
  const askedQ = (params.get("q") ?? "").trim();
  const askedKind = params.get("kind");
  const kind = KINDS.find((k) => k.id === askedKind);

  const [draft, setDraft] = useState(askedQ);
  const [f, setF] = useState(EMPTY);
  const [open, setOpen] = useState(false);
  const [limit, setLimit] = useState(PAGE);
  const [demoBusy, setDemoBusy] = useState(false);
  const [demoError, setDemoError] = useState("");
  // What the AI understood, kept for each search so going back to one is instant.
  const [heard, setHeard] = useState<Record<string, Heard>>({});

  useEffect(() => {
    setDraft(askedQ);
    setLimit(PAGE);
  }, [askedQ]);

  const searching = askedQ !== "";
  const now = heard[askedQ];

  useEffect(() => {
    if (!askedQ || now) return;
    const stop = new AbortController();
    (async () => {
      const body = await fetch("/api/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: askedQ }),
        signal: stop.signal,
      }).then((res) => res.json()).catch(() => null);
      if (stop.signal.aborted) return;
      const answer: Heard = body?.data?.heard ?? hearByRules(askedQ, foods);
      setHeard((h) => ({ ...h, [askedQ]: withLimits(askedQ, answer) }));
    })();
    return () => stop.abort();
  }, [askedQ, now, foods]);

  const goHome = () => {
    window.history.pushState(null, "", "/");
    setDraft("");
    setF(EMPTY);
    setOpen(false);
  };

  const submitSearch = (e: FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text) return;
    window.history.pushState(null, "", `/?q=${encodeURIComponent(text)}`);
    setF(EMPTY);
    setOpen(false);
    setLimit(PAGE);
  };

  const startDemo = async () => {
    setDemoBusy(true);
    setDemoError("");
    if (!(await newDemo("/chat"))) {
      setDemoBusy(false);
      setDemoError("Could not start the demo right now. Please try again.");
    }
  };

  const { all, onlyPlaces, close } = useMemo(
    () => browse(foods, { ...f, q: askedQ, kind: searching ? undefined : kind, heard: now }),
    [foods, f, askedQ, kind, searching, now]
  );
  const reading = searching && !now;
  const show = searching ? all.slice(0, limit) : all;
  const without = show.filter((d) => !PHOTOS[d.base]);
  const pictured = show.filter((d) => PHOTOS[d.base]);
  const parts = (searching
    ? GROUPS.map(([type, title]) => ({ title, list: pictured.filter((d) => typeOf(d) === type) }))
    : [{ title: kind?.title ?? "", list: pictured }]
  ).filter((p) => p.list.length);
  const on = Object.values(f).filter(Boolean).length;
  const change = (next: Partial<typeof EMPTY>) => { setF({ ...f, ...next }); setLimit(PAGE); };
  const pick = (name: "price" | "min" | "stars" | "sort", label: string, options: [string, string][]) => (
    <select aria-label={label} name={name} className={f[name] ? "on" : ""} value={f[name]} onChange={(e) => change({ [name]: e.target.value })}>
      {options.map(([v, text]) => <option key={v} value={v}>{text}</option>)}
    </select>
  );
  const title = (all.length > 0 && !searching && kind?.title) || (parts[0]?.title ?? (without.length ? "No real photo of these yet" : reading ? "Looking" : "Nothing fits that"));

  if (!kind && !searching) {
    return (
      <>
        <main className="open-home">
          <h1>What do you want to eat?</h1>
          {!signedIn && (
            <>
              <div className="open-actions">
                <button type="button" className="btn" disabled={demoBusy} onClick={startDemo}>
                  {demoBusy ? "Starting demo" : "Try the free demo"}
                </button>
                <Link className="btn second" href="/login">Log in</Link>
              </div>
              {demoError && <p className="open-err" role="alert">{demoError}</p>}
              <div className="open-or" aria-hidden="true">or</div>
            </>
          )}
          <form className="find" onSubmit={submitSearch}>
            <input
              type="search"
              value={draft}
              maxLength={200}
              enterKeyHint="search"
              onChange={(e) => setDraft(e.target.value)}
              aria-label="Search dishes or restaurants"
              placeholder="Something spicy under 100, or just say biryani"
            />
            <button type="submit" className="btn find-go">Search</button>
          </form>
          <p className="open-links">
            <Link href="/browse">Browse food</Link>
            <span aria-hidden="true">·</span>
            <Link href="/ai">Not sure? Answer a few quick questions</Link>
          </p>
          {!foods.length && <p className="none">No dish near you fits your profile right now.</p>}
        </main>
        <p className="foot">The photos are real, but these restaurants, prices, ratings and times are sample data. The photos weren&apos;t taken at these restaurants.</p>
      </>
    );
  }

  return (
    <>
      <section className="ask">
        <h1>What do you want to eat?</h1>
        <form className="find" onSubmit={submitSearch}>
          <input
            type="search"
            value={draft}
            maxLength={200}
            enterKeyHint="search"
            onChange={(e) => setDraft(e.target.value)}
            aria-label="Search dishes or restaurants"
            placeholder="Something spicy under 100, or just say biryani"
          />
          <button type="submit" className="btn find-go">Search</button>
        </form>
      </section>
      <section className="found" aria-label="Dishes">
        <p className="sr-only" role="status">{reading ? "Looking" : `${all.length} ${all.length === 1 ? "dish" : "dishes"}`}</p>
        <div className="headline">
          <h2>{title}</h2>
          <div>
            <button type="button" className="quiet" onClick={goHome}>Back</button>
            <button type="button" className="quiet" aria-expanded={open} onClick={() => setOpen(!open)}>Filters{on > 0 && ` (${on})`}</button>
          </div>
        </div>
        {open && (
          <div className="drawer" role="group" aria-label="Filters">
            {pick("sort", "Sort", [["", kind?.sort && !searching ? "Sort by" : "Best rated"], ["km", "Closest"], ["min", "Fastest"], ["price", "Cheapest"]])}
            {pick("price", "Price", [["", "Any price"], ["0-75", "Under ₹75"], ["75-125", "₹75 to ₹125"], ["125-99999", "₹125 and up"]])}
            {pick("min", "Time", [["", "Any time"], ["30", "Within 30 min"], ["40", "Within 40 min"]])}
            {pick("stars", "Rating", [["", "Any rating"], ["4", "4.0 and up"], ["4.5", "4.5 and up"]])}
            <label className={f.veg ? "on" : ""}><input type="checkbox" name="veg" checked={f.veg} onChange={(e) => change({ veg: e.target.checked })} />Veg only</label>
            {on > 0 && <button type="button" className="quiet" onClick={() => change(EMPTY)}>Clear</button>}
          </div>
        )}
        {reading && <p className="tip">AI is reading your search.</p>}
        {now?.missing && !onlyPlaces && <p className="tip">No {now.missing} near you.{all.length > 0 && " These are close to it."}</p>}
        {close && all.length > 0 && <p className="tip">Nothing fits all of that. These come closest.</p>}
        {now?.byRules && <p className="tip">The AI isn&apos;t connected right now, so I matched your words instead.</p>}
        {onlyPlaces && !reading && all.length > 0 && <p className="tip">No dish called {askedQ} near you. These are from places with that name.</p>}
        {!all.length && !reading && <p className="tip">{on ? "Try clearing a filter." : "Try another word."}</p>}
        {parts.map((p, i) => (
          <div key={p.title} className="part">
            {i > 0 && <h2>{p.title}</h2>}
            <div className="trio">{p.list.map((d) => <Dish key={d.id} f={d} />)}</div>
          </div>
        ))}
        {without.length > 0 && (
          <div className="part nopic">
            {parts.length > 0 && <h2>More dishes, no real photo yet</h2>}
            <div className="trio">{without.map((d) => <Dish key={d.id} f={d} />)}</div>
          </div>
        )}
        {show.length < all.length && <div className="links"><button type="button" className="btn second" onClick={() => setLimit(limit + PAGE)}>Show more</button></div>}
      </section>
      <p className="foot">The photos are real, but these restaurants, prices, ratings and times are sample data. The photos weren&apos;t taken at these restaurants.</p>
    </>
  );
}
