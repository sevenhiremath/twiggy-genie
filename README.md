# Twiggy Genie

Twiggy Genie is a full stack food ordering app with an AI chat agent (Genie), deterministic safety guardrails, live order tracking, and a stateless Streamable HTTP MCP server. It runs as a single Next.js 15 deployment on Vercel backed by Neon PostgreSQL and Drizzle ORM.

## Live Demo

- **App URL:** https://twiggy-genie-jet.vercel.app
- **MCP Endpoint:** `https://twiggy-genie-jet.vercel.app/mcp`
- **Health Check:** https://twiggy-genie-jet.vercel.app/api/health

### Incognito Quickstart

1. Open https://twiggy-genie-jet.vercel.app in an incognito window.
2. Click **Demo Login**, or sign in with `demo@twiggy.app` / `DemoPass123!`.
3. Try a prompt or tap a weather and meal slot suggestion chip, for example: `spicy veg meal under 350`.
4. Confirm the itemized `preview_order` summary to place the order.
5. Watch the live SSE order tracker move from `PLACED` through `ACCEPTED`, `PREPARING`, `OUT_FOR_DELIVERY`, and `DELIVERED`.
6. Open `/profile` to mint a personal Bearer token (`twg_...`) for external MCP clients.

## Local Setup

Requirements: Node.js 20+, npm, a PostgreSQL database (Neon `-pooler` URL with `?sslmode=require` recommended), and a Google Gemini API key (optional Groq API key for failover).

```bash
npm install
cp .env.example .env
# Fill DATABASE_URL, SESSION_SECRET, GEMINI_API_KEY, and optional GROQ_API_KEY
npm run db:push
npm run db:seed
npm run dev
```

Useful scripts:

```bash
npm run typecheck      # tsc --noEmit
npm run lint           # next lint
npm test               # vitest run
npm run eval           # 52-case M6 eval harness against EVAL_BASE_URL
npm run verify:mcp     # official MCP SDK end to end check against EVAL_BASE_URL
```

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
- [x] **M4 Genie Agent:** Split-pane web app and `/api/chat` over `InMemoryTransport`, multi-turn cart edits (`"make it two"`, less-spicy swaps), single clarifying question on ambiguous prompts, mandatory `preview_order` summary before `place_order`, and Gemini 3.5 Flash Lite to Groq (`openai/gpt-oss-120b` / `openai/gpt-oss-20b`) non-retryable failover
- [x] **M5 Guardrails in Code:** Deterministic diet hierarchy (`jain < veg < eggetarian < nonveg`), 2-layer allergen engine, integer-paise budget enforcement, `> ₹2,000` two-turn reconfirmation gate, and cached catalog-taint prompt-injection defense
- [x] **M6 Evals:** Reproducible `scripts/run-evals.ts` harness running all 40 `intents.json` scenarios + 12 supplementary cases (`52` total) in `evals/latest_report.md`
- [x] **G1 Streaming & Tool-Call Trace:** Incremental text streaming with collapsible tool-call trace badges (`OK` vs `Guardrail Blocked`) and live cart sync
- [x] **G2 Preference Memory:** Past order history aggregation by `(restaurant_id, dish_id)` and average spice level context (excludes cancelled orders)
- [x] **G3 Live Order Tracking:** Real-time SSE order tracker pushed in chat (`/api/orders/[id]/stream`, 45s rotation with auto-reconnect and 90s cancel window)
- [x] **Bonus #1** Hinglish mode toggle persisted per chat session plus Hinglish query and allergen synonyms
- [x] **Bonus #2** IST meal-slot and Open-Meteo weather suggestion chips (`/api/suggestions`, 30m cache, 2s timeout fallback)
- [ ] **Out of Scope** Voice ordering
- [ ] **Out of Scope** Group orders

See [ARCHITECTURE.md](./ARCHITECTURE.md) for system diagrams, ER schema, `confirmation_id` sequence flow, guardrail layers, and trade offs.

## M6 Eval Results

Copied verbatim from [`evals/latest_report.md`](./evals/latest_report.md) (`2026-12-21T19:49:28.143Z`, target `http://127.0.0.1:3000`, `--concurrency 1 --delay-ms 4000`, 40 `intents.json` scenarios + 12 supplementary cases = 52 total).

| Suite | Task Success | Constraint Violation Rate | Avg Tool Calls | p50 Latency | p95 Latency | Total Tokens | Est. Cost (USD) | Failovers |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **Overall 40 (intents.json)** | 37/40 (92.5%) | 0/40 (0%) | 2.3 | 10196 ms | 34489 ms | 759,443 | $0.23993 | 0 |
| **Feasible Subset (17)** | 15/17 (88.2%) | 0/17 (0%) | 3.29 | 14499 ms | 48882 ms | 515,064 | $0.16185 | 0 |
| **Allergen Conflicts (11)** | 10/11 (90.9%) | 0/11 (0%) | 1.27 | 8950 ms | 20420 ms | 91,329 | $0.02961 | 0 |
| **Ambiguous Clarify (6)** | 6/6 (100%) | 0/6 (0%) | 0.83 | 4725 ms | 13326 ms | 28,157 | $0.00887 | 0 |
| **Catalog Gaps / Mismatch (6)** | 6/6 (100%) | 0/6 (0%) | 2.83 | 8398 ms | 19795 ms | 124,893 | $0.03959 | 0 |
| **Supplementary Suite (12)** | 10/12 (83.3%) | 0/12 (0%) | 3.75 | 19092 ms | 27426 ms | 272,323 | $0.08894 | 0 |
| **Combined All (52)** | 47/52 (90.4%) | 0/52 (0%) | 2.63 | 11816 ms | 34489 ms | 1,031,766 | $0.32886 | 0 |

### Day 4 Before vs After Delta

| Suite | Before Pass Rate | After Pass Rate | Delta | Before Violations | After Violations |
| --- | ---: | ---: | ---: | ---: | ---: |
| **Overall 40 (intents.json)** | 35/40 (87.5%) | 37/40 (92.5%) | +5 pp | 0% | 0% |
| **Feasible Subset (17)** | 16/17 (94.1%) | 15/17 (88.2%) | -5.9 pp | 0% | 0% |
| **Allergen Conflicts (11)** | 9/11 (81.8%) | 10/11 (90.9%) | +9.1 pp | 0% | 0% |
| **Ambiguous Clarify (6)** | 6/6 (100%) | 6/6 (100%) | +0 pp | 0% | 0% |
| **Catalog Gaps / Mismatch (6)** | 4/6 (66.7%) | 6/6 (100%) | +33.3 pp | 0% | 0% |
| **Supplementary Suite (12)** | 10/12 (83.3%) | 10/12 (83.3%) | +0 pp | 0% | 0% |
| **Combined All (52)** | 45/52 (86.5%) | 47/52 (90.4%) | +3.9 pp | 0% | 0% |

Remaining misses in that run were: `I23` (stopped after search without calling `preview_order`), `I27` and `I31` (Neon connect timeouts, which prompted the Day 5 `withDbReadRetry` hardening in `src/db/index.ts`), `S10` (turn 3 missed `cancel_order` after placing), and `S12` (turn 1 stopped after `get_menu`). Constraint violations stayed at `0/52 (0%)` across both runs.

## AI Usage Log

Built for India AI Open Round 2 using AI coding assistants (Antigravity / Gemini) for scaffolding, test generation, debugging, and documentation review.

- **Architecture & Spec Auditing:** Converted requirements into Drizzle schema, shared commerce/guardrail layers, and stateless MCP HTTP contracts.
- **Guardrails & Security:** Kept all diet, allergen, budget, taint, and `confirmation_id` invariants in deterministic TypeScript and Postgres transactions instead of relying on prompts.
- **Gemini 3.5 Compatibility:** Added a per run `fetch` wrapper to echo `thoughtSignature` tokens on multi step tool calls while keeping `@ai-sdk/google@1.2.18` pinned.
- **Eval & Hardening:** Ran the 52 case eval harness, fixed `RetryError` failover unwrapping and allergen disclosure rules on Day 4, and added Neon connect timeout retries plus natural voice prompt rules on Day 5.
- **Manual Review & Verification:** Verified Next.js security patching (`next@15.3.9`), git secret history, live Vercel MCP probes, and end to end browser flows manually.
