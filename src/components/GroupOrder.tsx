"use client";

import { useCallback, useEffect, useState } from "react";
import { ALLERGEN_SYNONYMS } from "@/lib/constants";

interface GroupView {
  open: boolean;
  host_name: string;
  restaurant: { name: string; cuisine: string; rating: number };
  hidden_count: number;
  menu: Array<{ id: string; name: string; price_inr: number; veg_type: string; spice_level: number; allergens: string[]; rating: number }>;
  items: Array<{ name: string; quantity: number; notes: string }>;
  total_inr: number;
}

const DIETS = [["nonveg", "Everything"], ["eggetarian", "Eggetarian"], ["veg", "Vegetarian"], ["jain", "Jain"]] as const;
const ALLERGENS = Object.keys(ALLERGEN_SYNONYMS);

export function GroupOrder({ token }: { token: string }) {
  const [view, setView] = useState<GroupView | null>(null);
  const [name, setName] = useState("");
  const [diet, setDiet] = useState<string>("nonveg");
  const [allergens, setAllergens] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [fatal, setFatal] = useState<string | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const query = new URLSearchParams({ diet, allergens: allergens.join(",") });
      const res = await fetch(`/api/group/${encodeURIComponent(token)}?${query}`, { cache: "no-store", signal });
      const body = await res.json();
      if (body.ok) setView(body.data);
      else if (res.status === 404) setFatal(body.error.message);
    } catch {
      // Keep the last view. The next refresh retries.
    }
  }, [token, diet, allergens]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void load(controller.signal);
    }, 8000);
    return () => { controller.abort(); clearInterval(timer); };
  }, [load]);

  const add = async (dishId: string, dishName: string) => {
    if (!name.trim()) {
      setMessage({ ok: false, text: "Enter your name first, so the host knows whose dish it is." });
      return;
    }
    setBusy(dishId);
    setMessage(null);
    try {
      const res = await fetch(`/api/group/${encodeURIComponent(token)}/items`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: name.trim(), diet, allergens, dish_id: dishId, quantity: 1 }),
      });
      const body = await res.json();
      setMessage(body.ok ? { ok: true, text: `Added ${dishName}.` }
        : { ok: false, text: body.error?.message ?? "Could not add that dish." });
      await load();
    } catch {
      setMessage({ ok: false, text: "Network error. Check the cart before trying again." });
    } finally {
      setBusy(null);
    }
  };

  if (fatal || (view && !view.open)) {
    return (
      <main className="mx-auto max-w-xl px-5 py-20 text-center">
        <h1 className="text-2xl font-semibold">This group order is closed</h1>
        <p className="mt-2 text-sm text-stone-600">{fatal ?? "The host has ordered, cleared or changed the cart."}</p>
      </main>
    );
  }
  if (!view) return <main className="px-5 py-20 text-center text-sm text-stone-600">Loading the menu…</main>;

  return (
    <main className="mx-auto max-w-2xl bg-white px-5 py-8">
      <h1 className="text-2xl font-semibold tracking-tight">Add to {view.host_name}&apos;s order</h1>
      <p className="mt-1 text-sm text-stone-600">
        {view.restaurant.name} · {view.restaurant.cuisine} · {view.restaurant.rating.toFixed(1)} ★. {view.host_name} places the order.
      </p>

      <section className="mt-6 space-y-4 rounded-2xl border border-stone-200 p-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-sm font-medium">Your name
            <input value={name} maxLength={24} onChange={(e) => setName(e.target.value)} autoComplete="given-name"
              className="mt-1 w-full rounded-lg border border-stone-300 px-3 py-2 text-base font-normal" />
          </label>
          <label className="text-sm font-medium">What you eat
            <select value={diet} onChange={(e) => setDiet(e.target.value)}
              className="mt-1 w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-base font-normal">
              {DIETS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
        </div>
        <fieldset>
          <legend className="text-sm font-medium">Your allergies</legend>
          <div className="mt-2 flex flex-wrap gap-2">
            {ALLERGENS.map((a) => (
              <button key={a} type="button" aria-pressed={allergens.includes(a)}
                onClick={() => setAllergens((now) => now.includes(a) ? now.filter((x) => x !== a) : [...now, a])}
                className={`rounded-full border px-3 py-1.5 text-xs ${allergens.includes(a) ? "border-stone-900 bg-stone-900 text-white" : "border-stone-300 text-stone-700"}`}>
                {a.replace("_", " ")}
              </button>
            ))}
          </div>
        </fieldset>
      </section>

      <p role="status" className={`mt-4 min-h-5 text-sm ${message?.ok ? "text-emerald-700" : "text-rose-700"}`}>{message?.text}</p>

      <section>
        <h2 className="text-sm font-semibold">In the cart · ₹{view.total_inr.toFixed(2)} with delivery and GST</h2>
        <ul className="mt-2 space-y-1 text-sm text-stone-700">
          {view.items.map((i) => (
            <li key={i.name + i.notes}>{i.quantity} × {i.name}{i.notes && <span className="text-stone-500"> ({i.notes})</span>}</li>
          ))}
        </ul>
      </section>

      <section className="mt-6">
        <h2 className="text-sm font-semibold">Dishes that suit everyone</h2>
        {view.hidden_count > 0 && (
          <p className="mt-1 text-xs text-stone-500">{view.hidden_count} hidden because of someone&apos;s diet or allergies.</p>
        )}
        <ul className="mt-2 divide-y divide-stone-100">
          {view.menu.map((d) => (
            <li key={d.id} className="flex items-center justify-between gap-3 py-3">
              <div className="min-w-0">
                <p className="text-sm font-medium">{d.name}</p>
                <p className="text-xs text-stone-500">
                  ₹{d.price_inr} · {d.veg_type} · spice {d.spice_level}/5{d.allergens.length > 0 && ` · contains ${d.allergens.join(", ").replaceAll("_", " ")}`}
                </p>
              </div>
              <button type="button" disabled={busy !== null} onClick={() => void add(d.id, d.name)}
                className="shrink-0 rounded-lg bg-orange-600 px-4 py-2 text-sm font-semibold text-white hover:bg-orange-700 disabled:opacity-50">
                {busy === d.id ? "Adding…" : "Add"}
              </button>
            </li>
          ))}
        </ul>
        {view.menu.length === 0 && <p className="mt-3 text-sm text-stone-600">Nothing here suits everyone. Ask {view.host_name} to try another restaurant.</p>}
      </section>
    </main>
  );
}
