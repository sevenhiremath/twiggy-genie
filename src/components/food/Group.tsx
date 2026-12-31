"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import type { viewGroup } from "@/lib/commerce/group";
import { ALLERGEN_NAMES, DIET_NAMES } from "@/lib/constants";
import { bySize, sizeOf, type GroupDish } from "@/lib/food/group";
import { PHOTOS } from "@/lib/food/photos";
import { baseName, rupees } from "@/lib/food/pick";
import { Pic } from "./Shell";

type View = Awaited<ReturnType<typeof viewGroup>>;
const OFFLINE = "Can't reach the server. Check the order before you try again.";
const PHOTO_ORDER = Object.keys(PHOTOS);

export function Group({ token }: { token: string }) {
  const url = `/api/group/${encodeURIComponent(token)}`;
  const [view, setView] = useState<View | null>(null);
  const [closed, setClosed] = useState(false);
  const [name, setName] = useState("");
  const [diet, setDiet] = useState("nonveg");
  const [allergens, setAllergens] = useState<string[]>([]);
  const [size, setSize] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState("");
  const nameBox = useRef<HTMLInputElement>(null);
  const allergyList = useRef<HTMLDetailsElement>(null);
  const popup = useRef<HTMLDialogElement>(null);

  // The menu on screen is only right for the diet and allergies it was loaded for.
  const eater = JSON.stringify([diet, allergens]);
  const [loadedFor, setLoadedFor] = useState("");
  const checking = loadedFor !== eater;

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const res = await fetch(`${url}?${new URLSearchParams({ diet, allergens: allergens.join(",") })}`, { cache: "no-store", signal });
      const body = await res.json();
      if (body.ok) { setView(body.data); setClosed(!body.data.open); setLoadedFor(JSON.stringify([diet, allergens])); return true; }
      if (res.status === 404) { setClosed(true); return true; }
    } catch { /* It tries again in 8 seconds. */ }
    return signal?.aborted ?? false;
  }, [url, diet, allergens]);

  // Friends add dishes at the same time, so keep up with them.
  useEffect(() => {
    const stop = new AbortController();
    void load(stop.signal).then((ok) => { if (!ok) setNote("Can't check the menu right now. Trying again."); });
    const timer = setInterval(() => { if (document.visibilityState === "visible") void load(stop.signal); }, 8000);
    return () => { stop.abort(); clearInterval(timer); };
  }, [load]);

  useEffect(() => {
    if (!note) return;
    const timer = setTimeout(() => setNote(""), 6000);
    return () => clearTimeout(timer);
  }, [note]);

  // The allergy list closes on Escape or a tap outside it.
  useEffect(() => {
    const close = (e: Event) => {
      const list = allergyList.current;
      if (!list?.open) return;
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !list.contains(e.target as Node)) list.open = false;
    };
    document.addEventListener("click", close);
    document.addEventListener("keydown", close);
    return () => { document.removeEventListener("click", close); document.removeEventListener("keydown", close); };
  }, []);

  if (closed) {
    return (
      <main className="main group over">
        <h1>This order is closed</h1>
        <p className="lead">{view?.host_name ?? "Your friend"} has ordered, or changed the cart, or the link is more than 2 hours old.</p>
        <Link className="btn" href="/">See all dishes</Link>
      </main>
    );
  }
  if (!view) return <main className="main group"><p className="lead" role="status">{note || "Loading the menu"}</p></main>;

  const host = view.host_name;
  const add = async (d: GroupDish) => {
    if (!name.trim()) {
      setNote(`Type your name first, so ${host} knows whose dish it is.`);
      nameBox.current?.focus();
      return;
    }
    setBusy(d.id); setNote("");
    try {
      const res = await fetch(`${url}/items`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: name.trim(), diet, allergens, dish_id: d.id, quantity: 1 }),
      });
      const body = await res.json();
      await load();
      setNote(body.ok ? `Added ${d.name}.` : body.error?.message ?? "That didn't get added. Please try again.");
    } catch { setNote(OFFLINE); }
    setBusy("");
  };

  const card = (sizes: GroupDish[]) => {
    const base = baseName(sizes[0].name);
    const d = sizes.find((s) => s.id === size[base]) ?? sizes[0];
    const has = d.allergens.map((a) => (ALLERGEN_NAMES[a] ?? a).toLowerCase()).join(", ");
    return (
      <article key={base}>
        {PHOTOS[base] && <Pic src={PHOTOS[base].img} alt="" />}
        <p className="name"><span>{base}</span><span>{rupees(d.price_inr)}</span></p>
        <p>Spice {d.spice_level} of 5{has && `. Has ${has}`}</p>
        <div className="act">
          {sizes.length > 1 && (
            <select aria-label={`Which ${base}`} value={d.id} onChange={(e) => setSize({ ...size, [base]: e.target.value })}>
              {sizes.map((s) => <option key={s.id} value={s.id}>{[sizeOf(s.name), rupees(s.price_inr)].filter(Boolean).join(", ")}</option>)}
            </select>
          )}
          <button type="button" className="btn" disabled={busy !== "" || checking} aria-label={`Add ${d.name}`} onClick={() => add(d)}>{busy === d.id ? "Adding" : "Add"}</button>
        </div>
      </article>
    );
  };

  const place = (sizes: GroupDish[]) => PHOTO_ORDER.indexOf(baseName(sizes[0].name));
  const dishes = bySize(view.menu);
  const withPhoto = dishes.filter((s) => place(s) >= 0).sort((a, b) => place(a) - place(b));
  const without = dishes.filter((s) => place(s) < 0);
  const count = view.people.flatMap((p) => p.dishes).reduce((sum, d) => sum + d.quantity, 0);

  const order = (
    <>
      <h2>The order so far</h2>
      {view.people.map((p) => (
        <div className="person" key={p.host ? "host" : `friend ${p.name}`}>
          <b>{!p.host && p.name === name.trim() ? "You" : p.name}</b>
          {p.dishes.map((d) => <p key={d.name + d.total_inr}><span>{d.quantity > 1 && `${d.quantity} × `}{d.name}</span><span>{rupees(d.total_inr)}</span></p>)}
        </div>
      ))}
      <p className="total"><span>Total</span><span>{rupees(view.total_inr)}</span></p>
      <p className="small">With {rupees(view.delivery_inr)} delivery and 5% GST. {host} places the order, and only {host} can take a dish off.</p>
    </>
  );

  return (
    <main className="main group">
      <h1>Order with {host}</h1>
      <p className="place">{view.restaurant.name}, {view.restaurant.cuisine}, ★ {view.restaurant.rating.toFixed(1)}. {host} places the order.</p>

      <div className="whoami">
        <input ref={nameBox} aria-label="Your name" placeholder="Your name" autoComplete="given-name" maxLength={24} value={name} onChange={(e) => setName(e.target.value)} />
        <select aria-label="What you eat" value={diet} onChange={(e) => setDiet(e.target.value)}>
          <option value="nonveg">I eat everything</option>
          {["eggetarian", "veg", "jain"].map((id) => <option key={id} value={id}>{DIET_NAMES[id as keyof typeof DIET_NAMES]}</option>)}
        </select>
        <details ref={allergyList}>
          <summary><span>{allergens.length ? `No ${allergens.map((a) => ALLERGEN_NAMES[a].toLowerCase()).join(", ")}` : "Any allergies?"}</span></summary>
          <div>
            {Object.entries(ALLERGEN_NAMES).map(([id, label]) => (
              <label key={id}><input type="checkbox" checked={allergens.includes(id)} onChange={() => setAllergens(allergens.includes(id) ? allergens.filter((a) => a !== id) : [...allergens, id])} />{label}</label>
            ))}
          </div>
        </details>
      </div>

      <div className="sides">
        <section aria-label="Food" aria-busy={checking}>
          <div className="menu">{withPhoto.map(card)}</div>
          {without.length > 0 && <div className="more-food"><h2>{withPhoto.length ? "More dishes, no real photo yet" : "No real photo of these yet"}</h2><div>{without.map(card)}</div></div>}
          {!dishes.length && <><h2>Nothing here suits everyone</h2><p className="place">Ask {host} to try another restaurant.</p></>}
          {dishes.length > 0 && view.hidden_count > 0 && <p className="hid">{view.hidden_count} hidden because of someone&apos;s diet or allergies.</p>}
        </section>
        <aside>{order}</aside>
      </div>

      <p className="toast" role="status">{note}</p>
      <button type="button" className="btn see" onClick={() => popup.current?.showModal()}>{count} {count === 1 ? "dish" : "dishes"}, {rupees(view.total_inr)}. See the order</button>
      <dialog ref={popup} aria-label="The order so far" onClick={(e) => { if (e.target === popup.current) popup.current.close(); }}>
        <div>{order}<button type="button" className="btn" onClick={() => popup.current?.close()}>Back to the food</button></div>
      </dialog>
    </main>
  );
}
