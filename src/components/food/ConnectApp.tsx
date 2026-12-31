"use client";

import { useEffect, useState } from "react";
import { logOut } from "./account";

/** Ordering from another AI app, over MCP. */
export function ConnectApp({ demo }: { demo: boolean }) {
  const [address, setAddress] = useState("");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState("");
  const [note, setNote] = useState("");
  useEffect(() => setAddress(`${window.location.origin}/mcp`), []);

  const makeKey = async () => {
    setBusy(true); setNote("");
    try {
      const body = await fetch("/api/profile/token", { method: "POST" }).then((r) => r.json());
      if (body.ok) setKey(body.data.token);
      else setNote(body.error?.message ?? "Couldn't make a key. Please try again.");
    } catch { setNote("Can't reach the server. Check your internet and try again."); }
    setBusy(false);
  };
  const copy = async (what: string, text: string) => {
    try { await navigator.clipboard.writeText(text); setCopied(what); setNote(""); }
    catch { setCopied(""); setNote("Your browser didn't allow copying."); }
  };

  const bearer = `Bearer ${key || "YOUR_KEY"}`;
  const settings = (server: object) => JSON.stringify({ mcpServers: { "twiggy-genie": server } }, null, 2);
  const desktop = settings({ command: "npx", args: ["-y", "mcp-remote", address, "--header", `Authorization: ${bearer}`] });
  const cursor = settings({ url: address, headers: { Authorization: bearer } });
  const copyButton = (what: string, label: string, text: string) => <button type="button" className="btn second" onClick={() => copy(what, text)}>{copied === what ? "Copied" : label}</button>;

  return (
    <details className="connect">
      <summary>Use Twiggy from another AI app</summary>
      {demo ? (
        <>
          <p>Make your own account first. The demo can&apos;t make keys.</p>
          <div className="do"><button type="button" className="btn second" onClick={() => logOut("/login?new=1&next=%2Fprofile")}>Make an account</button></div>
        </>
      ) : (
        <>
          <p>Order from an AI app you already use. It gets the same menu, limits and rules as this site.</p>
          <h3>1. Make a key</h3>
          {key ? (
            <>
              <p><b>Copy it now. We only show it once.</b> It works for 30 days. Anyone who has it can order as you.</p>
              <div className="do"><code>{key}</code>{copyButton("key", "Copy key", key)}</div>
            </>
          ) : (
            <>
              <p>The key lets that app into your account for 30 days.</p>
              <div className="do"><button type="button" className="btn second" disabled={busy} onClick={makeKey}>{busy ? "Making a key" : "Make a key"}</button></div>
            </>
          )}
          <h3>2. Put it in your app</h3>
          <p>{key ? "These have your key in them already." : "Make a key first, so these include it."}</p>
          <div className="do">{copyButton("desktop", "Copy for a desktop AI app", desktop)}{copyButton("cursor", "Copy for Cursor", cursor)}</div>
          <h3>Any other app</h3>
          <p>It needs to support MCP. Give it this address, and your key as a Bearer token.</p>
          <div className="do"><code>{address}</code>{copyButton("address", "Copy address", address)}</div>
          {note && <p className="tell" role="alert">{note}</p>}
        </>
      )}
    </details>
  );
}
