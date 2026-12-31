"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { PHOTOS } from "@/lib/food/photos";
import { search, type Food } from "@/lib/food/pick";
import { Pic } from "./Shell";

const EMPTY = { price: "", min: "", stars: "", veg: false, sort: "" };
const PAGE = 24;
const ORDER = Object.keys(PHOTOS);

// Very wide photos are trimmed at the sides, but never by more than a tenth of their width.
const trim = (shape: number) => Math.max(shape * 0.9, Math.min(shape, 1.5));

/** Up to 4 photos in a row (3 on a tablet, 1 on a phone). Every photo in a row gets the same height. */
function widths(shapes: number[], W: number): (number | undefined)[] {
  const gap = 20;
  if (W < 640) return shapes.map(() => undefined);
  const rows = Math.ceil(shapes.length / (W < 1000 ? 3 : 4));
  const rowOf = (i: number) => Math.floor((i * rows) / shapes.length);
  return shapes.map((shape, i) => {
    const mates = shapes.filter((_, j) => rowOf(j) === rowOf(i));
    const height = Math.min((W - gap * (mates.length - 1)) / mates.reduce((a, b) => a + b, 0), 330);
    return Math.floor(height * shape * 100) / 100;
  });
}

const Facts = ({ f }: { f: Food }) => (
  <>
    <div className="name"><span>{f.name}</span><span>₹{f.price}</span></div>
    <p className="facts">{f.minutes} min · ★ {f.rating.toFixed(1)} · {f.km} km away</p>
    <p>{f.place}</p>
  </>
);

export function FoodList({ foods }: { foods: Food[] }) {
  const [q, setQ] = useState("");
  const [f, setF] = useState(EMPTY);
  const [limit, setLimit] = useState(PAGE);
  const [width, setWidth] = useState(0);
  const [bigGone, setBigGone] = useState(false);
  const list = useRef<HTMLElement>(null);
  const big = useRef<HTMLAnchorElement>(null);

  useEffect(() => {
    const size = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    size.observe(list.current!);
    // Once the big button scrolls away, a smaller one stays at the bottom.
    const seen = new IntersectionObserver(([e]) => setBigGone(!e.isIntersecting), { rootMargin: "-90px 0px 0px" });
    seen.observe(big.current!);
    return () => { size.disconnect(); seen.disconnect(); };
  }, []);

  const { all, onlyPlaces } = useMemo(() => {
    const searching = q.trim() !== "";
    const [lo, hi] = (f.price || "0-99999").split("-").map(Number);
    const byDish = searching ? search(foods, q) : foods;
    let show = (byDish.length ? byDish : search(foods, q, "place")).filter((d) =>
      d.price >= lo && d.price < hi && (!f.min || d.minutes <= +f.min) && (!f.stars || d.rating >= +f.stars) &&
        (!f.veg || d.vegType === "veg")
    );
    const by = { min: "minutes", price: "price", km: "km" }[f.sort] as "minutes" | "price" | "km" | undefined;
    if (by) show.sort((a, b) => a[by] - b[by]);
    if (!searching) {
      // Browsing shows each dish once, from the first place that fits. Searching shows every place.
      const once = new Map<string, Food>();
      for (const d of show) if (!once.has(d.base)) once.set(d.base, d);
      show = [...once.values()];
      if (!f.sort) show.sort((a, b) => ORDER.indexOf(a.base) - ORDER.indexOf(b.base));
    }
    return { all: show, onlyPlaces: !byDish.length };
  }, [foods, q, f]);

  const show = all.slice(0, q.trim() ? limit : undefined);
  const withPhoto = show.filter((d) => PHOTOS[d.base]);
  const without = show.filter((d) => !PHOTOS[d.base]);
  const shapes = withPhoto.map((d) => trim(PHOTOS[d.base].shape));
  const size = widths(shapes, width || 1368);
  const change = (next: Partial<typeof EMPTY>) => { setF({ ...f, ...next }); setLimit(PAGE); };
  const pick = (name: "price" | "min" | "stars" | "sort", label: string, options: [string, string][]) => (
    <select aria-label={label} name={name} className={f[name] ? "on" : ""} value={f[name]} onChange={(e) => change({ [name]: e.target.value })}>
      {options.map(([v, text]) => <option key={v} value={v}>{text}</option>)}
    </select>
  );

  return (
    <>
      <section className="ask">
        <h1>What do you want to eat?</h1>
        <div className="find">
          <input type="search" value={q} onChange={(e) => { setQ(e.target.value); setLimit(PAGE); }} aria-label="Search dishes or restaurants" placeholder="Search a dish or restaurant" />
        </div>
        <Link ref={big} className="ai" href="/ai">Can&apos;t decide? Let AI help you</Link>
      </section>
      <div className="filters" role="group" aria-label="Filters">
        {pick("price", "Price", [["", "Any price"], ["0-150", "Under ₹150"], ["150-300", "₹150 to ₹300"], ["300-99999", "₹300 and up"]])}
        {pick("min", "Time", [["", "Any time"], ["30", "Within 30 min"], ["40", "Within 40 min"]])}
        {pick("stars", "Rating", [["", "Any rating"], ["4", "4.0 and up"], ["4.5", "4.5 and up"]])}
        <label className={f.veg ? "on" : ""}><input type="checkbox" name="veg" checked={f.veg} onChange={(e) => change({ veg: e.target.checked })} />Veg only</label>
        {pick("sort", "Sort", [["", "Sort by"], ["min", "Fastest"], ["price", "Cheapest"], ["km", "Closest"], ["rating", "Best rated"]])}
        {Object.values(f).some(Boolean) && <button type="button" className="clear" onClick={() => change(EMPTY)}>Clear</button>}
        <output>{all.length} {all.length === 1 ? "dish" : "dishes"}</output>
      </div>
      <section ref={list} aria-label="Dishes">
        {onlyPlaces && all.length > 0 && <p className="none">No dish called {q.trim()} near you. These are from places with that name.</p>}
        <div className="row">
          {withPhoto.map((d, i) => (
            <Link key={d.id} href={`/dish/${d.id}`} className="card" style={{ width: size[i], ["--s" as string]: shapes[i] }}>
              <Pic src={PHOTOS[d.base].img} alt="" />
              <Facts f={d} />
              <p className="serves">{d.serves}.{d.also.length > 0 && ` Also serves ${d.also.join(" and ")}`}</p>
            </Link>
          ))}
        </div>
        {without.length > 0 && (
          <div className="plain">
            <h2>{withPhoto.length ? "More dishes, no real photo yet" : "No real photo of these yet"}</h2>
            <ul>{without.map((d) => <li key={d.id}><Link href={`/dish/${d.id}`}><Facts f={d} /></Link></li>)}</ul>
          </div>
        )}
        {!all.length && <p className="none">Nothing fits all of that. Try clearing a filter.</p>}
        {show.length < all.length && <div className="links"><button type="button" className="btn second" onClick={() => setLimit(limit + PAGE)}>Show more</button></div>}
      </section>
      <p className="foot">The photos are real, but these restaurants, prices, ratings and times are sample data. The photos weren&apos;t taken at these restaurants.</p>
      <Link className="ai float" href="/ai" hidden={!bigGone}>Can&apos;t decide? Let AI help you</Link>
    </>
  );
}
