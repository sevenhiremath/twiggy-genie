"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { browse, KINDS, kindPhoto, type Kind } from "@/lib/food/browse";
import { hearByRules, withLimits, type Heard } from "@/lib/food/heard";
import { PHOTOS } from "@/lib/food/photos";
import { typeOf, type Food } from "@/lib/food/pick";
import { Pic } from "./Shell";

const EMPTY = { price: "", min: "", stars: "", veg: false, sort: "" };
const PAGE = 24;
/** Wait for a pause in typing before asking the AI, so it reads words and not letters. */
const PAUSE = 700;
/** A search goes through everything, so its results are grouped. */
const GROUPS = [["meal", "Meals"], ["snack", "Snacks"], ["sweet", "Something sweet"]];

/** Name and price stand out. Minutes and distance sit on the photo, or under the name when there's no photo. */
function Dish({ f }: { f: Food }) {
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

export function FoodList({ foods }: { foods: Food[] }) {
  const [q, setQ] = useState("");
  const [f, setF] = useState(EMPTY);
  const [open, setOpen] = useState(false);
  const [limit, setLimit] = useState(PAGE);
  const [bigGone, setBigGone] = useState(false);
  const big = useRef<HTMLAnchorElement>(null);
  const typed = q.trim();
  const searching = typed !== "";
  // What the AI understood, kept for each search so going back to one is instant.
  const [heard, setHeard] = useState<Record<string, Heard>>({});
  const now = heard[typed];
  // The kind is in the address, so the browser's back button works.
  const asked = useSearchParams().get("kind");
  const kind = KINDS.find((k) => k.id === asked);
  const choose = (k?: Kind) => {
    window.history.pushState(null, "", k ? `/?kind=${k.id}` : "/");
    setF(EMPTY);
    setOpen(false);
  };

  useEffect(() => {
    // Once the big button scrolls away, a smaller one stays at the bottom.
    const seen = new IntersectionObserver(([e]) => setBigGone(!e.isIntersecting), { rootMargin: "-90px 0px 0px" });
    seen.observe(big.current!);
    return () => seen.disconnect();
  }, []);

  useEffect(() => {
    if (!typed || now) return;
    const stop = new AbortController();
    const wait = setTimeout(async () => {
      const body = await fetch("/api/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: typed }),
        signal: stop.signal,
      }).then((res) => res.json()).catch(() => null);
      if (stop.signal.aborted) return;
      const answer: Heard = body?.data?.heard ?? hearByRules(typed, foods);
      setHeard((h) => ({ ...h, [typed]: withLimits(typed, answer) }));
    }, PAUSE);
    return () => { clearTimeout(wait); stop.abort(); };
  }, [typed, now, foods]);

  const { all, onlyPlaces, close } = useMemo(() => browse(foods, { ...f, q, kind, heard: now }), [foods, f, q, kind, now]);
  const reading = searching && !now;
  const show = searching ? all.slice(0, limit) : all;
  const without = show.filter((d) => !PHOTOS[d.base]);
  const pictured = show.filter((d) => PHOTOS[d.base]);
  const parts = (searching ? GROUPS.map(([type, title]) => ({ title, list: pictured.filter((d) => typeOf(d) === type) })) : [{ title: kind?.title ?? "", list: pictured }]).filter((p) => p.list.length);
  const on = Object.values(f).filter(Boolean).length;
  const change = (next: Partial<typeof EMPTY>) => { setF({ ...f, ...next }); setLimit(PAGE); };
  const pick = (name: "price" | "min" | "stars" | "sort", label: string, options: [string, string][]) => (
    <select aria-label={label} name={name} className={f[name] ? "on" : ""} value={f[name]} onChange={(e) => change({ [name]: e.target.value })}>
      {options.map(([v, text]) => <option key={v} value={v}>{text}</option>)}
    </select>
  );
  const title = (all.length > 0 && !searching && kind?.title) || (parts[0]?.title ?? (without.length ? "No real photo of these yet" : reading ? "Looking" : "Nothing fits that"));

  return (
    <>
      <section className="ask">
        <h1>What do you want to eat?</h1>
        <div className="find">
          <input type="search" value={q} maxLength={200} onChange={(e) => { setQ(e.target.value); setLimit(PAGE); }} aria-label="Search dishes or restaurants" placeholder="Search a dish or restaurant" />
        </div>
        <Link ref={big} className="ai" href="/ai">Can&apos;t decide? Let AI help you</Link>
      </section>
      {!kind && !searching ? (
        <section className="start" aria-label="Kinds of food">
          {/* Only kinds this person can order something from. */}
          <div className="kinds">
            {KINDS.filter((k) => k.photos && foods.some(k.fits)).map((k) => {
              const photo = kindPhoto(foods, k);
              return <button type="button" key={k.id} onClick={() => choose(k)}>{photo && <Pic src={photo} alt="" />}<span>{k.title}</span></button>;
            })}
          </div>
          <div className="quick">
            {KINDS.filter((k) => !k.photos && foods.some(k.fits)).map((k) => <button type="button" key={k.id} onClick={() => choose(k)}>{k.title}</button>)}
          </div>
          {!foods.length && <p className="none">No dish near you fits your profile right now.</p>}
        </section>
      ) : (
        <section className="found" aria-label="Dishes">
          <p className="sr-only" role="status">{reading ? "Looking" : `${all.length} ${all.length === 1 ? "dish" : "dishes"}`}</p>
          <div className="headline">
            <h2>{title}</h2>
            <div>
              {!searching && <button type="button" className="quiet" onClick={() => choose()}>Back</button>}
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
          {onlyPlaces && !reading && all.length > 0 && <p className="tip">No dish called {typed} near you. These are from places with that name.</p>}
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
      )}
      <p className="foot">The photos are real, but these restaurants, prices, ratings and times are sample data. The photos weren&apos;t taken at these restaurants.</p>
      <Link className="ai float" href="/ai" hidden={!bigGone}>Can&apos;t decide? Let AI help you</Link>
    </>
  );
}
