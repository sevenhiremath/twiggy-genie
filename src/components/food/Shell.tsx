import Link from "next/link";
import type { ReactNode } from "react";

/** Hello in each city's own language: Kannada, Marathi, Hindi, Telugu or Tamil. */
const HELLO: Record<string, [lang: string, word: string]> = {
  Bengaluru: ["kn", "ನಮಸ್ಕಾರ"],
  Mumbai: ["mr", "नमस्कार"],
  Pune: ["mr", "नमस्कार"],
  Delhi: ["hi", "नमस्ते"],
  Hyderabad: ["te", "నమస్కారం"],
  Chennai: ["ta", "வணக்கம்"],
};

/** The black photo strip and the top bar, shared by every blue page. */
export function Shell({ children, city, signedIn, home = false, login = "/login" }: { children: ReactNode; city: string; signedIn: boolean; home?: boolean; login?: string | null }) {
  const hello = HELLO[city];
  return (
    <div className={home ? "food home" : "food"}>
      <div className="strip">
        {/* Fades in on the first screen only, so it doesn't replay on every page. */}
        <p className={home ? "late" : undefined}>
          Real food. Real photos.
          <Link href="/photos">See who took them</Link>
        </p>
      </div>
      <div className="wrap">
        <header className="top">
          <Link href="/" className="logo">Twiggy Genie</Link>
          <nav>
            {home ? <span className="city">{hello && <b lang={hello[0]}>{hello[1]}</b>} {city}</span> : <Link href="/">Dishes</Link>}
            {signedIn && <Link href="/chat">Chat</Link>}
            {signedIn ? <Link href="/cart">Cart</Link> : login && <Link href={login}>Log in</Link>}
          </nav>
        </header>
        {children}
      </div>
    </div>
  );
}

/** Wikimedia photos already come resized, so they skip Next's image server. */
export function Pic({ src, alt }: { src: string; alt: string }) {
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={src} alt={alt} loading="lazy" decoding="async" />;
}
