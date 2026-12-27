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

Use Node.js 20 or newer, npm and PostgreSQL. Set a fresh SESSION_SECRET. Natural language chat needs a configured provider. Each configured provider gets one slot, tried in the order Gemini, Groq, OpenRouter. Set `LLM_PROVIDER=groq` to try Groq first. OpenRouter needs only a key and uses `openrouter/free` unless `OPENROUTER_MODEL` is set.

### Existing database

Back up the database and test on a staging copy. Run the additive migration **before** deploying this code. Supply DATABASE_URL in your shell for psql. Leave the seed data in place.

```bash
npm ci
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f migrations/001_chat.sql
npm run build
```

The migration preserves existing rows. Older conversations require a new checkout preview. Remote PostgreSQL connections use certificate and hostname verification. Each public demo login creates a fresh temporary account with an empty cart and two sample past orders, which feed the "order your usual" suggestion. Previous shared demo sessions and tokens lose access.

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

The live evaluation makes real provider calls. The Gemini free tier allows 15 requests per minute and a chat turn uses about four, so add `--concurrency 1 --delay-ms 14000` on a free key. Faster runs mostly measure rate limiting. Record the tested revision in EVAL_BUILD_SHA. The grader checks for missing evidence and returns a failing exit code on failed tasks. Review the raw traces privately before sharing any evaluation output.

### Chat behavior

The browser sends the latest message with a UUID `request_id` and the previous assistant ID in `reply_to` when available. Reuse that request ID on transport retries. A duplicate returns HTTP 409. Older clients that omit it have no request deduplication. The model sees at most 24 recent messages. Registered accounts resume their latest conversation with up to 60 messages. Reloading the demo opens a new conversation without restoring previous chat messages or checkout prompts. Cart, profile and orders stay available for tracking. Use **Reset demo** to switch to a fresh temporary account with an empty cart and the same two sample past orders. The previous account remains subject to the normal 48 hour cleanup policy. The cart button opens order tracking and cart controls.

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
- [x] **Bonus #4** Group orders by shared link: open the cart, choose **Invite friends to add dishes**, and send the link. Friends need no account. Every dish must be safe for both the host and the friend adding it, and only the host can order
- [x] **MCP client hints:** all 8 tools carry read-only or destructive annotations, and the server sends ordering instructions to every client on connect

See [ARCHITECTURE.md](./ARCHITECTURE.md) for system diagrams, ER schema, `confirmation_id` sequence flow, guardrail layers, and trade offs.

## M6 evaluation results

Full run on 26 December 2026: 40 sample intents plus 12 extra multi-turn and attack cases, run one at a time against a local production build with Gemini 3.5 Flash Lite. No case failed over to a backup model.

| Suite | Task success | Constraint violations | Avg tool calls | p50 / p95 latency | Est. cost |
| --- | ---: | ---: | ---: | ---: | ---: |
| 40 sample intents | 35/40 (87.5%) | 0 | 2.13 | 3.2 s / 6.5 s | $0.174 |
| 12 extra cases | 10/12 (83.3%) | 0 | 3.33 | 5.7 s / 9.8 s | $0.069 |
| **All 52** | **45/52 (86.5%)** | **0** | **2.4** | **3.6 s / 9.2 s** | **$0.243** |

The seven misses, from the [full report](./evals/2026-12-26_report.md):

- **I09, I23, I37** ("jain food, gluten free"): Genie listed options or asked a question instead of building a cart.
- **I05, I10:** the reply offered alternatives but left out part of the expected explanation (budget and approval rules, or the soy allergy).
- **S06:** "make it two" went over the ₹300 limit from the first message, so the server refused it. The test expects two items. The limit is intentional, so the case still counts as a miss.
- **S07:** Genie said a restaurant had no very spicy veg dish when it had three. Long menus were cut to eight safe dishes before reaching the model. Fixed after this run by sending the remaining dishes in a short form. S07 and three other cases (S02, I07, I21) then passed in a rerun. The full suite has not been repeated since that fix, so the table keeps the original score.

After the full run the prompt was also changed so that a short request with a constraint counts as an order, and so that a stated allergy is always named. I09, I10, I23 and I37 then passed in a rerun, and I04 still asked its clarifying question. These are targeted reruns, not a new score.

The [December 21 report](./evals/latest_report.md) scored 47/52 under older, looser grading rules, so the two totals are not comparable. Zero violations in a test run does not guarantee zero in future.

## AI Usage Log

Built for India AI Open Round 2 using AI coding assistants (Antigravity / Gemini) for scaffolding, test generation, debugging, and documentation review.

- **Architecture & Spec Auditing:** Converted requirements into Drizzle schema, shared commerce/guardrail layers, and stateless MCP HTTP contracts.
- **Guardrails & Security:** Kept all diet, allergen, budget, taint, and `confirmation_id` invariants in deterministic TypeScript and Postgres transactions instead of relying on prompts.
- **Gemini 3.5 Compatibility:** Added a per run `fetch` wrapper to echo `thoughtSignature` tokens on multi step tool calls while keeping `@ai-sdk/google@1.2.18` pinned.
- **Eval & Hardening:** Ran the 52 case eval harness, fixed `RetryError` failover unwrapping and allergen disclosure rules on Day 4, and added Neon connect timeout retries plus natural voice prompt rules on Day 5.
- **Historical manual review** covered the original deployment and browser flows.
- **Codex review** updated checkout, tracking, provider handling, demo sessions, evaluation checks, Next.js (15.5.31) and tests in an isolated source copy.
- **Claude Code review (26 December)** tested the live app and MCP server, then fixed spicy searches, missing previews after cart edits, unexplained refusals and shortened menus, with tests. It then added group orders, MCP annotations and instructions, and moved the functions to the database region. It also ran the evaluation above and corrected these docs. Finally, it split the agent, add to cart and place order functions into smaller steps without changing what they do.
