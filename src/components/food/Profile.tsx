"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import type { SerializedUserProfile } from "@/lib/auth/session";
import { ALLERGEN_NAMES, CANONICAL_CITIES, DIET_NAMES, normalizeAllergenToken } from "@/lib/constants";
import type { Fits } from "@/lib/food/list";
import { PHOTOS } from "@/lib/food/photos";
import { logOut, newDemo } from "./account";
import { ConnectApp } from "./ConnectApp";
import { Pic } from "./Shell";

const formOf = (u: SerializedUserProfile) => ({
  name: u.name, city: u.city, address: u.address, diet: u.diet as string, allergens: u.allergens, budget: u.default_budget_inr === null ? "" : String(u.default_budget_inr),
});
const OFFLINE = "Can't reach the server. Nothing was saved, and your changes are still here.";
const send = (url: string, method: string, body: object) =>
  fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());

export function Profile({ user, fits: start }: { user: SerializedUserProfile; fits: Fits }) {
  const [saved, setSaved] = useState(formOf(user));
  const [you, setYou] = useState(saved);
  const [fits, setFits] = useState(start);
  const [other, setOther] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const demo = user.is_eval;
  const moving = you.city !== saved.city;

  const change = (more: Partial<typeof you>) => { setYou({ ...you, ...more }); setNote(""); };

  // Count again when the city, diet or allergies change. Only the newest answer is used.
  const choice = JSON.stringify({ city: you.city, diet: you.diet, allergens: you.allergens });
  const shown = useRef(choice);
  useEffect(() => {
    if (shown.current === choice) return;
    let old = false;
    send("/api/fits", "POST", JSON.parse(choice))
      .then((b) => { if (!old && b.ok) { shown.current = choice; setFits(b.data); } })
      .catch(() => {}); // keep the last count
    return () => { old = true; };
  }, [choice]);

  const toggle = (id: string) => change({ allergens: you.allergens.includes(id) ? you.allergens.filter((a) => a !== id) : [...you.allergens, id] });
  const addOther = () => {
    const id = normalizeAllergenToken(other); // "Peanuts" becomes peanut
    if (id && !you.allergens.includes(id)) change({ allergens: [...you.allergens, id] });
    setOther("");
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true); setNote("");
    try {
      const { budget, ...rest } = you;
      const body = await send("/api/profile", "PATCH", { ...rest, default_budget_inr: budget ? Number(budget) : null });
      if (body.ok) {
        setSaved(formOf(body.data.user)); setYou(formOf(body.data.user));
        setNote(body.data.cart_cleared ? "Saved. Your cart is empty now." : "Saved");
      } else setNote(body.error?.message ?? "That didn't save. Please try again.");
    } catch { setNote(OFFLINE); }
    setBusy(false);
  };

  const own = you.allergens.filter((a) => !ALLERGEN_NAMES[a]);
  return (
    <main className="main">
      <h1>{demo ? "Your demo profile" : `Hi, ${saved.name}`}</h1>
      {demo
        ? <p className="lead">You&apos;re using the demo. <button type="button" className="link" onClick={() => logOut("/login?new=1&next=%2Fprofile")}>Make your own account</button> to keep your settings.</p>
        : <p className="lead">{user.email}</p>}

      <div className="me">
        <form onSubmit={save}>
          <h2>What you eat</h2>
          <fieldset>
            <legend>Diet</legend>
            <div className="picks">{Object.entries(DIET_NAMES).map(([id, name]) => <label key={id}><input type="radio" name="diet" checked={you.diet === id} onChange={() => change({ diet: id })} />{name}</label>)}</div>
          </fieldset>
          <fieldset>
            <legend>Allergies</legend>
            <div className="picks">{[...Object.keys(ALLERGEN_NAMES), ...own].map((id) => <label key={id}><input type="checkbox" checked={you.allergens.includes(id)} onChange={() => toggle(id)} />{ALLERGEN_NAMES[id] ?? id}</label>)}</div>
            <div className="other">
              <input aria-label="Another allergy" placeholder="Another one, like sesame" maxLength={40} value={other} onChange={(e) => setOther(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addOther(); } }} />
              <button type="button" className="btn second" onClick={addOther}>Add</button>
            </div>
          </fieldset>
          <label className="field">Most you want to pay for one order
            <input type="number" min="1" max="1000000" step="any" inputMode="decimal" placeholder="No limit" value={you.budget} onChange={(e) => change({ budget: e.target.value })} />
            <small>In rupees, with delivery and GST. Leave it empty for no limit.</small>
          </label>

          <h2>Your details</h2>
          <label className="field">Name<input autoComplete="name" required maxLength={80} pattern=".*\S.*" value={you.name} onChange={(e) => change({ name: e.target.value })} /></label>
          <label className="field">City<select value={you.city} onChange={(e) => change({ city: e.target.value })}>{CANONICAL_CITIES.map((c) => <option key={c}>{c}</option>)}</select></label>
          {moving && <p className="wrong" role="alert">Moving to {you.city} empties your cart. Update your address too.</p>}
          <label className="field">Delivery address<input autoComplete="street-address" required maxLength={250} pattern=".*\S.*" value={you.address} onChange={(e) => change({ address: e.target.value })} /></label>

          <div className="save">
            <button className="btn" disabled={busy}>{busy ? "Saving" : "Save"}</button>
            <p role="status">{note || (JSON.stringify(you) !== JSON.stringify(saved) && !busy ? "Not saved yet." : "")}</p>
          </div>
        </form>

        <section className="fits" aria-live="polite">
          <h2>{fits.count ? `${fits.count.toLocaleString("en-IN")} dishes you can order in ${fits.city}` : `Nothing in ${fits.city} fits all of this`}</h2>
          {fits.count === 0 && <p className="lead">Take off an allergy you don&apos;t have, or pick another diet.</p>}
          <div>{fits.photos.map((name) => <figure key={name}><Pic src={PHOTOS[name].img} alt={name} /><figcaption aria-hidden>{name}</figcaption></figure>)}</div>
        </section>
      </div>

      <ConnectApp demo={demo} />
      <div className="more out">
        <button type="button" className="link" onClick={() => logOut()}>Log out</button>
        {demo && <button type="button" className="link" onClick={async () => { if (!(await newDemo("/profile"))) setNote("Couldn't start a new demo. Try again in a minute."); }}>Start a new demo</button>}
      </div>
    </main>
  );
}
