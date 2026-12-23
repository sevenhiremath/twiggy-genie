# Twiggy Genie

Twiggy Genie is a full stack food ordering app with an AI chat agent (Genie), deterministic safety guardrails, live order tracking, and a stateless Streamable HTTP MCP server. It runs as a single Next.js 15 deployment on Vercel backed by Neon PostgreSQL and Drizzle ORM.

## Live Demo

Production builds on Vercel apply the additive chat migration after compilation and verify the schema before release. Preview builds skip this step. Use a migrated staging database for previews.

- **App URL:** https://twiggy-genie-jet.vercel.app
- **MCP Endpoint:** `https://twiggy-genie-jet.vercel.app/mcp`
- **Health Check:** https://twiggy-genie-jet.vercel.app/api/health

### Incognito Quickstart

1. Open https://twiggy-genie-jet.vercel.app in an incognito window.
2. Click **Try the demo**, or sign in with `demo@twiggy.app` / `DemoPass123!`.
3. Type a request or tap a suggestion to edit it. Press Send when ready.
4. Confirm the itemized `preview_order` summary to place the order.
5. Watch the live SSE order tracker move from `PLACED` through `ACCEPTED`, `PREPARING`, `OUT_FOR_DELIVERY`, and `DELIVERED`.
6. Use a registered account to open `/profile` to mint a personal Bearer token (`twg_...`) for external MCP clients.

## Local Setup

Use Node.js 20 or newer, npm and PostgreSQL. Set a fresh SESSION_SECRET. Natural language chat needs a configured provider. The default order is Gemini then Groq. OpenRouter requires both a key and an explicit model and only runs if one of the two provider slots is free.

### Existing database

Back up the database and test on a staging copy. Run the additive migration **before** deploying this code. Supply DATABASE_URL in your shell for psql. Leave the seed data in place.

```bash
npm ci
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f migrations/001_chat.sql
npm run build
```

The migration preserves existing rows. Older conversations require a new checkout preview. Remote PostgreSQL connections use certificate and hostname verification. Public demo logins start with an empty cart and no sample orders. Previous shared demo sessions and tokens lose access.

### New disposable local database

```bash
npm ci
cp .env.example .env
# Set the local DATABASE_URL, SESSION_SECRET and provider keys in .env.
npm run db:push
npm run db:seed
npm run dev
```

Use the schema push and seed commands only on a disposable database. The push uses force and the seed rewrites data.

### Verification

Use a separate seeded test database. For the last two commands, start the app and set EVAL_BASE_URL to its local address.

```bash
npm run typecheck
npm run lint
npm test
npm run build
npm run verify:mcp
npm run eval -- --output evals/latest_v2.md --save-json evals/latest_v2.json
```

The live evaluation makes paid provider calls when configured. Record the tested revision in EVAL_BUILD_SHA. The grader checks for missing evidence and returns a failing exit code on failed tasks. Review the raw traces privately before sharing any evaluation output.

### Chat behavior

The browser sends the latest message with a UUID `request_id` and the previous assistant ID in `reply_to` when available. Reuse that request ID on transport retries. A duplicate returns HTTP 409. Older clients that omit it have no request deduplication. The model sees at most 24 recent messages. Registered accounts resume their latest conversation with up to 60 messages. Reloading the demo opens a new conversation without restoring previous chat messages or checkout prompts. Cart, profile and orders stay available for tracking. Use **Reset demo** to switch to a fresh temporary account with an empty cart and no order memory. The previous account remains subject to the normal 48 hour cleanup policy. The cart button opens order tracking and cart controls.

The server asks for explicit approval after an itemized preview. Orders above ₹2,000 require a second reply. Direct MCP and REST clients must collect approval themselves and attest to the extra approval through `confirm_high_value`. Chat can recognize common budget, dietary and allergen phrases. Keep critical dietary restrictions in the profile because free text recognition is incomplete. Start a new chat to clear temporary preferences.

## Mint an Eval Token (`POST /api/eval/token`)

Evaluation harnesses can mint an isolated temporary user and Bearer token with one HTTP call. Eval tokens are rate limited to 300 requests/min/IP and auto scoped to their own cart and order history.

```bash
curl -sS -X POST https://twiggy-genie-jet.vercel.app/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{
    "diet": "veg",
    "allergens": ["peanut"],
    "city": "Bangalore",
    "budget": 1500
  }'
```

Response:

```json
{ "token": "twg_..." }
```

Use that token in the `Authorization: Bearer twg_...` header when calling `POST /mcp`. Cookies and `?token=` query params are intentionally ignored on `/mcp`.

## Connect External MCP Clients

Replace `<YOUR_TWG_TOKEN>` with a token from `/profile` or `POST /api/eval/token`.

### MCP Inspector

```bash
npx @modelcontextprotocol/inspector
```

Select **Streamable HTTP**, set the URL to `https://twiggy-genie-jet.vercel.app/mcp`, and add the header:

```text
Authorization: Bearer <YOUR_TWG_TOKEN>
```

### Cursor (`~/.cursor/mcp.json` or `.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "twiggy-genie": {
      "url": "https://twiggy-genie-jet.vercel.app/mcp",
      "headers": {
        "Authorization": "Bearer <YOUR_TWG_TOKEN>"
      }
    }
  }
}
```

### Claude Desktop (`claude_desktop_config.json`)

```json
{
  "mcpServers": {
    "twiggy-genie": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "https://twiggy-genie-jet.vercel.app/mcp",
        "--header",
        "Authorization: Bearer <YOUR_TWG_TOKEN>"
      ]
    }
  }
}
```

### Exposed MCP Tools (8)

1. `search_restaurants`
2. `get_menu`
3. `add_to_cart`
4. `view_cart`
5. `preview_order`
6. `place_order`
7. `track_order`
8. `cancel_order`

## Feature Status

- [x] **M1 Auth & Profile:** Sign up, login (plus 1-click Demo Login), `scrypt` passwords, `jose` HttpOnly cookies, per-user profile (address, city, diet, allergens, default budget), and `/profile` 30-day SHA-256 Bearer token manager
- [x] **M2 Commerce API:** 120 restaurants and 3,000 dishes across 6 cities, search filters (cuisine, veg/Jain, price, rating, Haversine + prep ETA), menus, single-restaurant carts, closed-restaurant blocking, and timestamp-driven order status simulator (`PLACED` -> `ACCEPTED` -> `PREPARING` -> `OUT_FOR_DELIVERY` -> `DELIVERED` / `CANCELLED`)
- [x] **M3 MCP Server:** Stateless Streamable HTTP at `/mcp` (JSON mode, 64 KiB body cap, Origin allowlist, Bearer-only auth, `POST /api/eval/token`), 8 typed tools with mirrored flat envelopes, and single-use `confirmation_id` checkout
- [x] **M4 Genie Agent** supports chat over in memory MCP, cart edits, live server-locked constraint pills, server generated checkout summaries and up to three providers per turn (Gemini, Groq, optional OpenRouter `openrouter/free`).
- [x] **M5 Guardrails in Code:** Deterministic diet hierarchy (`jain < veg < eggetarian < nonveg`), 2-layer allergen engine, integer-paise budget enforcement, `> ₹2,000` two-turn reconfirmation gate, and cached catalog-taint prompt-injection defense
- [x] **M6 Evals** includes 40 intent cases and 12 supplementary cases.
- [x] **G1 Streaming & Tool-Call Trace:** Incremental text streaming with collapsible tool-call trace badges (`OK` vs `Guardrail Blocked`) and live cart sync
- [x] **G2 Preference Memory:** Past order history aggregation by `(restaurant_id, dish_id)` and average spice level context (excludes cancelled orders)
- [x] **G3 Live Order Tracking:** Real-time SSE order tracker pushed in chat (`/api/orders/[id]/stream`, 45s rotation with auto-reconnect and 90s cancel window)
- [x] **Bonus #1** Hinglish mode toggle persisted per chat session plus Hinglish query, allergen, and server-enforced session-limit synonyms
- [x] **Bonus #2** IST meal-slot and Open-Meteo weather suggestion chips (`/api/suggestions`, 30m cache, 2s timeout fallback)
- [x] **Bonus #3** Voice ordering (browser-native speech-to-text mic in composer + speech-out replies toggle and per-message Listen button with `en-IN` / `hi-IN` locale switching)
- [ ] **Out of Scope** Group orders

See [ARCHITECTURE.md](./ARCHITECTURE.md) for system diagrams, ER schema, `confirmation_id` sequence flow, guardrail layers, and trade offs.

## Historical M6 evaluation

The [December 21 report](./evals/latest_report.md) recorded 47 of 52 tasks under the previous grading rules. It predates the changes in this package. A fresh provider run is required to score this version. A zero count of detected violations in the old run gives no guarantee for future orders.

## AI Usage Log

Built for India AI Open Round 2 using AI coding assistants (Antigravity / Gemini) for scaffolding, test generation, debugging, and documentation review.

- **Architecture & Spec Auditing:** Converted requirements into Drizzle schema, shared commerce/guardrail layers, and stateless MCP HTTP contracts.
- **Guardrails & Security:** Kept all diet, allergen, budget, taint, and `confirmation_id` invariants in deterministic TypeScript and Postgres transactions instead of relying on prompts.
- **Gemini 3.5 Compatibility:** Added a per run `fetch` wrapper to echo `thoughtSignature` tokens on multi step tool calls while keeping `@ai-sdk/google@1.2.18` pinned.
- **Eval & Hardening:** Ran the 52 case eval harness, fixed `RetryError` failover unwrapping and allergen disclosure rules on Day 4, and added Neon connect timeout retries plus natural voice prompt rules on Day 5.
- **Historical manual review** covered the original deployment and browser flows.
- **Codex review** updated checkout, tracking, provider handling, demo sessions, evaluation checks, Next.js (15.5.31) and tests in an isolated source copy.
