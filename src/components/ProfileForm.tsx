"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  Check,
  Copy,
  KeyRound,
  Loader2,
  Save,
  Terminal,
  User,
} from "lucide-react";
import { ALLERGEN_SYNONYMS, CANONICAL_CITIES, CANONICAL_DIETS } from "@/lib/constants";
import type { SerializedUserProfile } from "./types";

const COMMON_ALLERGENS = Object.keys(ALLERGEN_SYNONYMS);

interface ProfileFormProps {
  initialUser: SerializedUserProfile;
}

export function ProfileForm({ initialUser }: ProfileFormProps) {
  const [user, setUser] = useState<SerializedUserProfile>(initialUser);
  const [name, setName] = useState(initialUser.name);
  const [address, setAddress] = useState(initialUser.address);
  const [city, setCity] = useState(initialUser.city);
  const [diet, setDiet] = useState(initialUser.diet);
  const [allergens, setAllergens] = useState<string[]>(initialUser.allergens);
  const [customAllergen, setCustomAllergen] = useState("");
  const [budgetText, setBudgetText] = useState(
    initialUser.default_budget_inr !== null ? String(initialUser.default_budget_inr) : ""
  );

  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  const [minting, setMinting] = useState(false);
  const [mintedToken, setMintedToken] = useState<string | null>(null);
  const [mintedExpiresAt, setMintedExpiresAt] = useState<string | null>(null);
  const [mintError, setMintError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [origin, setOrigin] = useState("http://127.0.0.1:3000");

  useEffect(() => {
    if (typeof window !== "undefined") {
      setOrigin(window.location.origin);
    }
  }, []);

  const toggleAllergen = (token: string) => {
    setAllergens((prev) =>
      prev.includes(token) ? prev.filter((a) => a !== token) : [...prev, token]
    );
  };

  const addCustomAllergen = () => {
    const cleaned = customAllergen.trim().toLowerCase();
    if (!cleaned) return;
    if (!allergens.includes(cleaned)) {
      setAllergens((prev) => [...prev, cleaned]);
    }
    setCustomAllergen("");
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSaveMessage(null);
    setSaveError(null);

    let defaultBudgetInr: number | null = null;
    if (budgetText.trim().length > 0) {
      const parsed = Number(budgetText.trim());
      if (!Number.isFinite(parsed) || parsed <= 0) {
        setSaveError("Enter a budget above 0, or leave it blank.");
        setSaving(false);
        return;
      }
      defaultBudgetInr = parsed;
    }

    try {
      const res = await fetch("/api/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          address: address.trim(),
          city,
          diet,
          allergens,
          default_budget_inr: defaultBudgetInr,
        }),
      });
      const body = await res.json();
      if (!res.ok || !body.ok) {
        setSaveError(body?.error?.message ?? "Couldn't save your profile. Please try again.");
        return;
      }
      setUser(body.data.user as SerializedUserProfile);
      const clearedNote = body.data.cart_cleared
        ? " Cart cleared due to city change."
        : "";
      setSaveMessage(
        `Profile saved.${clearedNote} Active confirmations were invalidated.`
      );
    } catch {
      setSaveError("Can't reach the server. Check your connection and save again.");
    } finally {
      setSaving(false);
    }
  };

  const handleMintToken = async () => {
    setMinting(true);
    setMintError(null);
    try {
      const res = await fetch("/api/profile/token", { method: "POST" });
      const body = await res.json();
      if (!res.ok || !body.ok) {
        setMintError(body?.error?.message ?? "Couldn't create a token. Please try again.");
        return;
      }
      setMintedToken(body.data.token as string);
      setMintedExpiresAt(body.data.expires_at as string);
    } catch {
      setMintError("Can't reach the server. Check your connection and try again.");
    } finally {
      setMinting(false);
    }
  };

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 2000);
    } catch {
      // Clipboard API unavailable
    }
  };

  const mcpUrl = `${origin}/mcp`;
  const tokenPlaceholder = mintedToken ?? "<YOUR_TWIGGY_BEARER_TOKEN>";

  const claudeSnippet = JSON.stringify(
    {
      mcpServers: {
        "twiggy-genie": {
          command: "npx",
          args: [
            "-y",
            "mcp-remote",
            mcpUrl,
            "--header",
            `Authorization: Bearer ${tokenPlaceholder}`,
          ],
        },
      },
    },
    null,
    2
  );

  const cursorSnippet = JSON.stringify(
    {
      mcpServers: {
        "twiggy-genie": {
          url: mcpUrl,
          headers: {
            Authorization: `Bearer ${tokenPlaceholder}`,
          },
        },
      },
    },
    null,
    2
  );

  const inspectorCmd = `npx @modelcontextprotocol/inspector`;

  return (
    <div className="mx-auto max-w-3xl px-4 py-8 space-y-6">
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <Link
            href="/"
            className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-stone-200 bg-white text-stone-600 hover:bg-stone-100 transition-colors"
            aria-label="Back to Genie chat"
          >
            <ArrowLeft className="h-4 w-4" />
          </Link>
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-stone-900">
              Profile &amp; MCP Access
            </h1>
            <p className="text-xs text-stone-500">{user.email}</p>
          </div>
        </div>
      </div>

      {/* Profile Preferences Form */}
      <form
        onSubmit={handleSave}
        className="rounded-3xl border border-stone-200 bg-white p-6 shadow-sm space-y-5"
      >
        <div className="flex items-center gap-2 pb-3 border-b border-stone-100">
          <User className="h-4 w-4 text-orange-600" />
          <h2 className="text-sm font-semibold text-stone-900">
            Dining Profile &amp; Guardrails
          </h2>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-stone-700 mb-1">
              Display name
            </label>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full rounded-xl border border-stone-200 px-3 py-2 text-sm text-stone-900 focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-100"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-stone-700 mb-1">
              City
            </label>
            <select
              value={city}
              onChange={(e) => setCity(e.target.value)}
              className="w-full rounded-xl border border-stone-200 bg-white px-3 py-2 text-sm text-stone-900 focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-100"
            >
              {CANONICAL_CITIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            {city !== user.city && (
              <p className="mt-1 text-[11px] text-amber-700">
                Heads up: changing city clears your cart.
              </p>
            )}
          </div>
        </div>

        <div>
          <label className="block text-xs font-medium text-stone-700 mb-1">
            Default delivery address
          </label>
          <input
            type="text"
            required
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            className="w-full rounded-xl border border-stone-200 px-3 py-2 text-sm text-stone-900 focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-100"
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-stone-700 mb-1">
              Diet preference
            </label>
            <select
              value={diet}
              onChange={(e) => setDiet(e.target.value as typeof diet)}
              className="w-full rounded-xl border border-stone-200 bg-white px-3 py-2 text-sm text-stone-900 focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-100"
            >
              {CANONICAL_DIETS.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-stone-700 mb-1">
              Default budget cap (₹, optional)
            </label>
            <input
              type="number"
              min="1"
              step="1"
              value={budgetText}
              onChange={(e) => setBudgetText(e.target.value)}
              placeholder="No limit"
              className="w-full rounded-xl border border-stone-200 px-3 py-2 text-sm text-stone-900 focus:border-orange-500 focus:outline-none focus:ring-2 focus:ring-orange-100"
            />
          </div>
        </div>

        <div>
          <label className="block text-xs font-medium text-stone-700 mb-2">
            Allergens (matching dishes are always blocked)
          </label>
          <div className="flex flex-wrap gap-2">
            {COMMON_ALLERGENS.map((token) => {
              const selected = allergens.includes(token);
              return (
                <button
                  key={token}
                  type="button"
                  onClick={() => toggleAllergen(token)}
                  className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                    selected
                      ? "border-rose-300 bg-rose-100 text-rose-800"
                      : "border-stone-200 bg-stone-50 text-stone-600 hover:bg-stone-100"
                  }`}
                >
                  {token.replace("_", " ")}
                </button>
              );
            })}
          </div>
          <div className="mt-2.5 flex gap-2">
            <input
              type="text"
              value={customAllergen}
              onChange={(e) => setCustomAllergen(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  addCustomAllergen();
                }
              }}
              placeholder="Add custom allergen (e.g. sesame)"
              className="flex-1 rounded-xl border border-stone-200 px-3 py-1.5 text-xs text-stone-900 focus:border-orange-500 focus:outline-none"
            />
            <button
              type="button"
              onClick={addCustomAllergen}
              className="rounded-xl border border-stone-200 bg-stone-100 px-3 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-200 transition-colors"
            >
              Add
            </button>
          </div>
        </div>

        {saveError && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
            {saveError}
          </div>
        )}
        {saveMessage && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-700">
            {saveMessage}
          </div>
        )}

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 rounded-xl bg-orange-600 px-4 py-2 text-sm font-semibold text-white hover:bg-orange-700 disabled:opacity-60 transition-colors"
          >
            {saving ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Save className="h-4 w-4" />
            )}
            Save profile
          </button>
        </div>
      </form>

      {user.is_eval ? <p className="text-sm text-stone-600">Sign up for your own account to create an MCP token.</p> : (
      <section className="rounded-3xl border border-stone-200 bg-white p-6 shadow-sm space-y-5">
        <div className="flex items-start justify-between gap-4 pb-3 border-b border-stone-100">
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-orange-600" />
            <div>
              <h2 className="text-sm font-semibold text-stone-900">
                Personal MCP Bearer Token (30 days)
              </h2>
              <p className="text-[11px] text-stone-500">
                Stored hashed with SHA-256. Connect Claude Desktop, Cursor, or MCP Inspector to{" "}
                <code className="font-mono text-stone-700">{mcpUrl}</code>.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleMintToken}
            disabled={minting}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-stone-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-stone-800 disabled:opacity-60 transition-colors"
          >
            {minting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <KeyRound className="h-3.5 w-3.5" />
            )}
            Mint 30-day token
          </button>
        </div>

        {mintError && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
            {mintError}
          </div>
        )}

        {mintedToken && (
          <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-emerald-800">
                Here’s your token. Copy it now, we only show it once.
              </span>
              {mintedExpiresAt && (
                <span className="text-[11px] text-emerald-700">
                  Expires {new Date(mintedExpiresAt).toLocaleDateString()}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              <code className="flex-1 overflow-x-auto rounded-lg bg-white px-3 py-2 font-mono text-xs text-stone-900 border border-emerald-200">
                {mintedToken}
              </code>
              <button
                type="button"
                onClick={() => copyText("token", mintedToken)}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-emerald-700 px-3 py-2 text-xs font-medium text-white hover:bg-emerald-800"
              >
                {copiedKey === "token" ? (
                  <>
                    <Check className="h-3.5 w-3.5" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    Copy
                  </>
                )}
              </button>
            </div>
          </div>
        )}

        <div className="space-y-4">
          <SnippetBlock
            title="Claude Desktop config"
            id="claude"
            code={claudeSnippet}
            copiedKey={copiedKey}
            onCopy={copyText}
          />
          <SnippetBlock
            title="Cursor MCP config (.cursor/mcp.json)"
            id="cursor"
            code={cursorSnippet}
            copiedKey={copiedKey}
            onCopy={copyText}
          />
          <div className="rounded-2xl border border-stone-200 bg-stone-50 p-4 space-y-2">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-stone-800">
                <Terminal className="h-3.5 w-3.5 text-orange-600" />
                MCP Inspector
              </span>
              <button
                type="button"
                onClick={() => copyText("inspector", inspectorCmd)}
                className="inline-flex items-center gap-1 rounded-lg border border-stone-200 bg-white px-2.5 py-1 text-[11px] font-medium text-stone-700 hover:bg-stone-100"
              >
                {copiedKey === "inspector" ? (
                  <>
                    <Check className="h-3 w-3 text-emerald-600" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="h-3 w-3" />
                    Copy
                  </>
                )}
              </button>
            </div>
            <pre className="overflow-x-auto rounded-lg bg-stone-900 px-3 py-2 font-mono text-[11px] text-stone-100">
              {inspectorCmd}
            </pre>
            <p className="text-[11px] text-stone-500">
              Select Transport: <strong>Streamable HTTP</strong>, URL:{" "}
              <code className="font-mono text-stone-700">{mcpUrl}</code>, and add header{" "}
              <code className="font-mono text-stone-700">
                Authorization: Bearer &lt;token&gt;
              </code>
              .
            </p>
          </div>
        </div>
      </section>)}
    </div>
  );
}

function SnippetBlock({
  title,
  id,
  code,
  copiedKey,
  onCopy,
}: {
  title: string;
  id: string;
  code: string;
  copiedKey: string | null;
  onCopy: (key: string, text: string) => void;
}) {
  return (
    <div className="rounded-2xl border border-stone-200 bg-stone-50 p-4 space-y-2">
      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold text-stone-800">{title}</span>
        <button
          type="button"
          onClick={() => onCopy(id, code)}
          className="inline-flex items-center gap-1 rounded-lg border border-stone-200 bg-white px-2.5 py-1 text-[11px] font-medium text-stone-700 hover:bg-stone-100"
        >
          {copiedKey === id ? (
            <>
              <Check className="h-3 w-3 text-emerald-600" />
              Copied
            </>
          ) : (
            <>
              <Copy className="h-3 w-3" />
              Copy
            </>
          )}
        </button>
      </div>
      <pre className="overflow-x-auto rounded-lg bg-stone-900 p-3 font-mono text-[11px] text-stone-100">
        {code}
      </pre>
    </div>
  );
}
