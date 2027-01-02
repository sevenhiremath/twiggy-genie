"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useMemo, useState } from "react";
import { browse, KINDS, kindPhoto, type Kind } from "@/lib/food/browse";
import { PHOTOS } from "@/lib/food/photos";
import type { Food } from "@/lib/food/pick";
import { Dish } from "./FoodList";
import { Pic } from "./Shell";

const EMPTY = { price: "", min: "", stars: "", veg: false, sort: "" };

export function BrowseFood({ foods }: { foods: Food[] }) {
  const asked = useSearchParams().get("kind");
  const kind = KINDS.find((k) => k.id === asked);
  const [f, setF] = useState(EMPTY);
  const [open, setOpen] = useState(false);

  const choose = (k?: Kind) => {
    window.history.pushState(null, "", k ? `/browse?kind=${k.id}` : "/browse");
    setF(EMPTY);
    setOpen(false);
  };

  const { all } = useMemo(() => browse(foods, { ...f, q: "", kind }), [foods, f, kind]);
  const pictured = all.filter((d) => PHOTOS[d.base]);
  const without = all.filter((d) => !PHOTOS[d.base]);
  const on = Object.values(f).filter(Boolean).length;
  const change = (next: Partial<typeof EMPTY>) => setF({ ...f, ...next });
  const pick = (name: "price" | "min" | "stars" | "sort", label: string, options: [string, string][]) => (
    <select aria-label={label} name={name} className={f[name] ? "on" : ""} value={f[name]} onChange={(e) => change({ [name]: e.target.value })}>
      {options.map(([v, text]) => <option key={v} value={v}>{text}</option>)}
    </select>
  );

  return (
    <>
      <section className="ask">
        <h1>Browse food</h1>
        <p className="browse-back"><Link href="/">Back to search</Link></p>
      </section>
      {!kind ? (
        <section className="start" aria-label="Kinds of food">
          <div className="kinds">
            {KINDS.filter((k) => k.photos && foods.some(k.fits)).map((k) => {
              const photo = kindPhoto(foods, k);
              return (
                <button type="button" key={k.id} onClick={() => choose(k)}>
                  {photo && <Pic src={photo} alt="" />}
                  <span>{k.title}</span>
                </button>
              );
            })}
          </div>
          <div className="quick">
            {KINDS.filter((k) => !k.photos && foods.some(k.fits)).map((k) => (
              <button type="button" key={k.id} onClick={() => choose(k)}>{k.title}</button>
            ))}
          </div>
          {!foods.length && <p className="none">No dish near you fits your profile right now.</p>}
        </section>
      ) : (
        <section className="found" aria-label="Dishes">
          <p className="sr-only" role="status">{all.length} {all.length === 1 ? "dish" : "dishes"}</p>
          <div className="headline">
            <h2>{all.length > 0 ? kind.title : "Nothing fits that"}</h2>
            <div>
              <button type="button" className="quiet" onClick={() => choose()}>Back</button>
              <button type="button" className="quiet" aria-expanded={open} onClick={() => setOpen(!open)}>Filters{on > 0 && ` (${on})`}</button>
            </div>
          </div>
          {open && (
            <div className="drawer" role="group" aria-label="Filters">
              {pick("sort", "Sort", [["", kind.sort ? "Sort by" : "Best rated"], ["km", "Closest"], ["min", "Fastest"], ["price", "Cheapest"]])}
              {pick("price", "Price", [["", "Any price"], ["0-75", "Under ₹75"], ["75-125", "₹75 to ₹125"], ["125-99999", "₹125 and up"]])}
              {pick("min", "Time", [["", "Any time"], ["30", "Within 30 min"], ["40", "Within 40 min"]])}
              {pick("stars", "Rating", [["", "Any rating"], ["4", "4.0 and up"], ["4.5", "4.5 and up"]])}
              <label className={f.veg ? "on" : ""}><input type="checkbox" name="veg" checked={f.veg} onChange={(e) => change({ veg: e.target.checked })} />Veg only</label>
              {on > 0 && <button type="button" className="quiet" onClick={() => change(EMPTY)}>Clear</button>}
            </div>
          )}
          {!all.length && <p className="tip">{on ? "Try clearing a filter." : "No dish fits this right now."}</p>}
          {pictured.length > 0 && (
            <div className="part">
              <div className="trio">{pictured.map((d) => <Dish key={d.id} f={d} />)}</div>
            </div>
          )}
          {without.length > 0 && (
            <div className="part nopic">
              {pictured.length > 0 && <h2>More dishes, no real photo yet</h2>}
              <div className="trio">{without.map((d) => <Dish key={d.id} f={d} />)}</div>
            </div>
          )}
        </section>
      )}
      <p className="foot">The photos are real, but these restaurants, prices, ratings and times are sample data. The photos weren&apos;t taken at these restaurants.</p>
    </>
  );
}
