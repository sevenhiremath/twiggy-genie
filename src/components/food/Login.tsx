"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { ALLERGEN_NAMES, CANONICAL_CITIES, DEMO_USER_EMAIL, DEMO_USER_PASSWORD, DIET_NAMES } from "@/lib/constants";
import { PHOTOS } from "@/lib/food/photos";
import { Pic } from "./Shell";

const EMPTY = { name: "", email: "", password: "", diet: "", allergens: [] as string[], city: "Bengaluru", address: "" };

type Screen = "login" | "account" | "food";
const SCREENS: Record<Screen, { title: string; lead: string; photos: string[] }> = {
  login: { title: "Log in to order", lead: "Looking around is free. You need an account to order.", photos: ["Masala Dosa", "Pav Bhaji"] },
  account: { title: "Make an account", lead: "Step 1 of 2", photos: ["Chole Bhature", "Gulab Jamun"] },
  food: { title: "What can you eat?", lead: "Step 2 of 2", photos: ["Idli Sambar", "Vada Pav"] },
};

const post = async (path: string, body: object) => {
  const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => null);
  return { status: res.status, error: res.ok ? "" : (data?.error?.message as string | undefined) ?? "That didn't work. Please try again." };
};

export function Login({ next, start }: { next: string; start: Screen }) {
  const [screen, setScreen] = useState<Screen>(start);
  const [you, setYou] = useState(EMPTY); // kept when you go back or something fails
  const [busy, setBusy] = useState<"" | "demo" | "form">("");
  const [error, setError] = useState("");
  const [taken, setTaken] = useState(false);
  const [peek, setPeek] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  const { title: heading, lead, photos } = SCREENS[screen];

  // A new screen starts at the top, and screen readers hear its heading.
  const first = useRef(screen);
  useEffect(() => {
    if (first.current === screen) return;
    first.current = screen;
    scrollTo(0, 0);
    title.current?.focus();
  }, [screen]);

  const show = (to: Screen) => { setScreen(to); setError(""); setTaken(false); setPeek(false); };

  const read = (form: HTMLFormElement) => {
    const data = new FormData(form);
    const now = { ...you, ...Object.fromEntries(data) };
    if (screen === "food") now.allergens = data.getAll("allergens").map(String);
    setYou(now);
    return now;
  };

  const send = async (kind: "demo" | "form", path: string, body: object) => {
    setBusy(kind); setError(""); setTaken(false);
    try {
      const { status, error: message } = await post(path, body);
      if (!message) return window.location.replace(next); // stays busy until the next page loads
      if (path.endsWith("signup") && /already exists|^(name|email|password):/.test(message)) {
        show("account"); // the problem is on step 1
        if (message.includes("already exists")) setTaken(true);
        else setError("Check your name, email and password, then try again.");
      } else setError(status === 401 ? "That email and password don't match. Check them and try again." : message);
    } catch {
      setError("Can't reach the server. Check your internet and try again. What you typed is still here.");
    }
    setBusy("");
  };

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (busy) return;
    const now = read(e.currentTarget);
    if (screen === "account") show("food");
    else if (screen === "food") void send("form", "/api/auth/signup", now);
    else void send("form", "/api/auth/login", { email: now.email, password: now.password });
  };

  const signup = screen !== "login";
  return (
    <main className="main enter">
      <div className="pics">
        {photos.map((name) => <span key={name} style={{ "--s": PHOTOS[name].shape } as React.CSSProperties}><Pic src={PHOTOS[name].img} alt={name} /></span>)}
      </div>
      <section>
        <h1 ref={title} tabIndex={-1}>{heading}</h1>
        <p className="lead">{lead}</p>
        {screen === "login" && (
          <>
            <button type="button" className="btn wide demo" disabled={!!busy} onClick={() => send("demo", "/api/auth/login", { email: DEMO_USER_EMAIL, password: DEMO_USER_PASSWORD })}>
              {busy === "demo" ? "Starting the demo" : "Try the demo"}
            </button>
            <p>No sign up. You get a veg account in Bengaluru.</p>
            <p className="or">or use your email</p>
          </>
        )}
        {error && <p className="wrong" role="alert">{error}</p>}
        {taken && <p className="wrong" role="alert">You already have an account with this email. <button type="button" className="link" onClick={() => show("login")}>Log in instead</button></p>}

        {/* method="post" keeps the password out of the address bar if someone submits before the page is ready. */}
        <form key={screen} method="post" onSubmit={submit} onChange={(e) => read(e.currentTarget)}>
          {screen === "account" && <label className="field">Name<input name="name" autoComplete="name" required maxLength={80} pattern=".*\S.*" defaultValue={you.name} /></label>}
          {screen !== "food" && (
            <>
              <label className="field">Email<input name="email" type="email" autoComplete="email" required maxLength={254} pattern="\S+@\S+\.\S+" title="Like you@example.com" defaultValue={you.email} /></label>
              <div className="field">
                <label htmlFor="password">Password</label>
                <div className="pass">
                  <input id="password" name="password" type={peek ? "text" : "password"} autoComplete={signup ? "new-password" : "current-password"} required minLength={signup ? 8 : undefined} maxLength={128} aria-describedby={signup ? "password-help" : undefined} defaultValue={you.password} />
                  <button type="button" aria-label={peek ? "Hide password" : "Show password"} onClick={() => setPeek(!peek)}>{peek ? "Hide" : "Show"}</button>
                </div>
                {signup && <small id="password-help">At least 8 characters</small>}
              </div>
            </>
          )}
          {screen === "food" && (
            <>
              <fieldset>
                <legend>What do you eat?</legend>
                <div className="picks">{Object.entries(DIET_NAMES).map(([id, name]) => <label key={id}><input type="radio" name="diet" value={id} required defaultChecked={you.diet === id} />{name}</label>)}</div>
              </fieldset>
              <fieldset>
                <legend>Any allergies? Skip this if you have none.</legend>
                <div className="picks">{Object.entries(ALLERGEN_NAMES).map(([id, name]) => <label key={id}><input type="checkbox" name="allergens" value={id} defaultChecked={you.allergens.includes(id)} />{name}</label>)}</div>
              </fieldset>
              <label className="field">City<select name="city" defaultValue={you.city}>{CANONICAL_CITIES.map((c) => <option key={c}>{c}</option>)}</select></label>
              <label className="field">Delivery address<input name="address" autoComplete="street-address" required maxLength={250} pattern=".*\S.*" defaultValue={you.address} /></label>
            </>
          )}
          <button className={`btn${signup ? "" : " second"}`} disabled={!!busy}>
            {screen === "account" ? "Next" : screen === "food" ? (busy ? "Making your account" : "Make my account") : busy === "form" ? "Logging in" : "Log in"}
          </button>
        </form>
        {screen === "food" ? <button type="button" className="link" disabled={!!busy} onClick={() => show("account")}>Back</button>
          : signup ? <p className="swap">Have an account? <button type="button" className="link" onClick={() => show("login")}>Log in</button></p>
          : <p className="swap">New here? <button type="button" className="link" disabled={!!busy} onClick={() => show("account")}>Make an account</button></p>}
      </section>
    </main>
  );
}
