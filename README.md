# Twiggy Genie

Twiggy Genie is a food ordering app with real food photos and an AI you can talk to. Pick a dish yourself, or ask for "something spicy under ₹300, no peanuts" and Genie finds a dish, builds the cart and shows you the total. Nothing gets ordered until you say yes.

You can use it on the web, or plug it into Cursor or any other MCP client. It's one Next.js 15 app on Vercel with a Neon Postgres database.

| Find what you want | Say yes, and track the order | Friends add dishes by link |
| --- | --- | --- |
| <img src="docs/images/home.jpg" width="380" alt="The first screen: a search box, a button to let AI help, and photos for Meals, Snacks, South Indian and Something sweet, and quick picks such as Under ₹75 and Closest"> | <img src="docs/images/tracking.jpg" width="380" alt="An order on its way, in big words, with the food and the bill"> | <img src="docs/images/group.jpg" width="190" alt="A friend's phone, adding a dish to a shared order"> |

The food photos are from Wikimedia Commons. Everyone who took one is credited on the [photos page](https://twiggy-genie-jet.vercel.app/photos). The restaurants, prices and ratings are sample data.

| What | Result |
| --- | --- |
| AI tasks done right, on 27 December 2026 | 47 of 52, including 36 of the 40 sample intents |
| Diet, allergy or budget rules broken in that run | 0 |
| Automated tests, on 1 January 2027 | 136 pass |

The AI tasks haven't been rerun since the January redesign. The misses and the slow replies are in [Eval results](#eval-results).

## Try it

- App: https://twiggy-genie-jet.vercel.app
- MCP endpoint: `https://twiggy-genie-jet.vercel.app/mcp`
- Health check: https://twiggy-genie-jet.vercel.app/api/health

### Two minute tour

1. Open https://twiggy-genie-jet.vercel.app in an incognito window.
2. Click **Try the demo**, or sign in with `demo@twiggy.app` / `DemoPass123!`.
3. Pick a photo such as Meals or South Indian, or a quick pick such as Under ₹75, search for a dish, tap **Can't decide? Let AI help you**, or open **Chat** and type what you want.
4. Check the bill, then order.
5. Watch the order move until it's delivered.
6. Want to order from your own AI app? Sign up, open your profile and tap **Make a key** (`twg_...`).

## Run it locally

You'll need Node.js 20 or newer, npm and PostgreSQL. Set a fresh `SESSION_SECRET`.

Chat needs at least one model key. Genie tries Gemini first, then Groq, then OpenRouter, and skips any you haven't set up. Set `LLM_PROVIDER=groq` to put Groq first. OpenRouter only needs a key, and uses `openrouter/free` unless you set `OPENROUTER_MODEL`.

### With a database you already have

Back it up and try this on a staging copy first. Run the migration **before** you deploy the code, with `DATABASE_URL` set in your shell. Don't touch the seed data.

```bash
npm ci
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f migrations/001_chat.sql
npm run build
```

The migration keeps your existing rows. Older chats will need a new checkout preview, and old shared demo sessions and tokens stop working. Remote Postgres connections check the certificate and hostname.

On Vercel, production builds run this migration for you and check the schema before going live. Preview builds don't, so point them at a staging database that already has it.

### With a fresh throwaway database

```bash
npm ci
cp .env.example .env
# Set the local DATABASE_URL, SESSION_SECRET and provider keys in .env.
npm run db:push
npm run db:seed
npm run dev
```

Only run `db:push` and `db:seed` on a database you can afford to lose. The push is forced and the seed overwrites data.

### Check that it works

Use a separate test database with the seed data in it. For the last two commands, start the app and set `EVAL_BASE_URL` to its local address.

```bash
npm run typecheck
npm run lint
npm test
npm run build
npm run verify:mcp
npm run eval -- --output evals/latest_v2.md --save-json evals/latest_v2.json
```

The eval calls real models. Gemini's free tier allows 15 requests a minute and one chat message uses about four, so add `--concurrency 1 --delay-ms 14000` if you're on a free key. Go faster and you're mostly testing the rate limit.

Set `EVAL_BUILD_SHA` so you know which version you tested. The command fails if any task fails or has missing evidence. Read the raw traces yourself before sharing them.

## How chat behaves

- Genie always shows an itemised preview and waits for a clear yes. Orders above ₹2,000 need a second yes.
- It picks up common ways of saying a budget, diet or allergy, but it won't catch every phrasing. **If an allergy matters, put it in your profile.**
- Limits you mention in chat last for that chat. Start a new one to clear them.
- The model sees your last 24 messages at most.
- Registered users come back to their latest chat, up to 60 messages. In the demo, a reload starts a new chat but keeps your cart, profile and orders.
- Every demo login gets its own temporary account with an empty cart and two sample past orders, which is where "order your usual" comes from. **Start a new demo** gives you a new one. Old ones are deleted after 48 hours.

If you're calling the chat API yourself, send a UUID `request_id` with each message, plus the previous assistant message's ID in `reply_to` if you have it. Use the same `request_id` when you retry. A duplicate gets HTTP 409. Without a `request_id`, there's no duplicate protection.

If you're calling MCP or REST directly, asking the user is your job. Send `confirm_high_value` only after they've said yes a second time.

## Get a test token (`POST /api/eval/token`)

One call gives you a temporary user and a token. It has its own cart and orders, so tests don't get in each other's way. The limit is 300 requests a minute per IP.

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

Use that token in the `Authorization: Bearer twg_...` header when calling `POST /mcp`. `/mcp` ignores cookies and `?token=` in the URL on purpose.

## Connect your own MCP client

Swap `<YOUR_TWG_TOKEN>` for a token from `/profile` or `POST /api/eval/token`.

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

### Desktop AI apps (the app's own MCP settings file)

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

### The 8 MCP tools

1. `search_restaurants`
2. `get_menu`
3. `add_to_cart`
4. `view_cart`
5. `preview_order`
6. `place_order`
7. `track_order`
8. `cancel_order`

## Feature status

- [x] **M1 Auth and profile.** Sign up, log in or use the one-click demo. Your profile holds your address, city, diet, allergens and default budget. Passwords use `scrypt`, sessions are HttpOnly cookies, and MCP tokens last 30 days and are stored as SHA-256 hashes.
- [x] **M2 Commerce API.** 120 restaurants and 3,000 dishes in 6 cities. Search by cuisine, veg or Jain, price, rating and delivery time. A cart holds one restaurant at a time, and closed restaurants can't take orders. Order status moves on a timer (`PLACED` -> `ACCEPTED` -> `PREPARING` -> `OUT_FOR_DELIVERY` -> `DELIVERED` / `CANCELLED`).
- [x] **M3 MCP server.** Stateless Streamable HTTP at `/mcp` with 8 typed tools. Bearer token only, with an Origin allowlist and a 64 KiB body limit. Each `confirmation_id` works once.
- [x] **M4 Genie.** The chat agent uses the same MCP tools, connected in memory. It edits the cart, shows your active limits, and tries up to three model providers per message. The server writes the checkout summary, so those totals come from code, not the model.
- [x] **M5 Guardrails in code.** Diet (`jain < veg < eggetarian < nonveg`), allergens, budget in whole paise, the second yes above ₹2,000, and a check that blocks delivery addresses planted in restaurant text.
- [x] **M6 Evals.** 40 intent cases and 12 extra ones. Results are below.
- [x] **G1 Streaming and tool trace.** Replies stream in. Tap **What I did** under one to see each step in plain words, and what was stopped.
- [x] **G2 Memory.** Genie knows what you usually order and how spicy you like it. Cancelled orders don't count.
- [x] **G3 Live tracking.** Order status streams into the chat (`/api/orders/[id]/stream`) and reconnects by itself every 45 seconds. You can cancel for the first 90 seconds.
- [x] **Bonus 1: Hinglish.** You can set the reply language for each chat, and Genie understands Hinglish food, allergy and limit words.
- [x] **Bonus 2: Time and weather suggestions.** `GET /api/suggestions` uses Indian meal times and Open-Meteo, cached for 30 minutes. If the weather takes over 2 seconds, it carries on without it. The chat page now starts with photo ideas instead, so it doesn't show these.
- [x] **Bonus 3: Voice.** Talk into the mic, or have replies read out in `en-IN` or `hi-IN`. It uses the browser's own speech support.
- [x] **Bonus 4: Group orders.** Open the cart, tap **Invite friends to add dishes** and send the link. Friends don't need an account. A dish has to be safe for you and for the friend adding it, and the bill is split by person. Only you can place the order.
- [x] **MCP hints.** Each tool says whether it only reads or changes something, and the server sends ordering instructions when a client connects.

[ARCHITECTURE.md](./ARCHITECTURE.md) has the diagrams, the data model, the checkout flow and the trade-offs.

> **How I built this:** the idea, the design choices and the rules are mine, and I used agentic AI tools to help me build it.

## Eval results

Full run on 27 December 2026: the 40 sample intents plus 12 extra multi-turn and attack cases. They ran one at a time against a local production build with Gemini 3.5 Flash Lite, and never fell back to another model. This was before the January 2027 redesign, and it hasn't been rerun since.

| Suite | Task success | Constraint violations | Avg tool calls | p50 / p95 latency | Est. cost |
| --- | ---: | ---: | ---: | ---: | ---: |
| 40 sample intents | 36/40 (90%) | 0 | 2.42 | 8.4 s / 21.0 s | $0.195 |
| 12 extra cases | 11/12 (91.7%) | 0 | 3.83 | 12.5 s / 51.1 s | $0.082 |
| **All 52** | **47/52 (90.4%)** | **0** | **2.75** | **8.8 s / 21.1 s** | **$0.277** |

All 17 sample intents that should end in an order did. Here are the five misses, from the [full report](./evals/2026-12-27_report.md):

- **I05** ("order 10 paneer biryanis for the office"): Genie said there was no paneer biryani and offered other dishes, but didn't mention the budget or the second yes above ₹2,000.
- **I10** ("chinese food, I am allergic to soy"): it offered other cuisines without mentioning the soy allergy. This passed when we reran it on its own on 26 December, so it comes and goes.
- **I06, I29**: Genie said the restaurant was "not available" and the dish was "unavailable". That's true, but the grader looks for other words. We didn't loosen it after seeing the score.
- **S06**: "make it two" went over the ₹300 limit from the first message, so the server said no. The test expects two items. We want that limit, so it stays a miss.

The [26 December run](./evals/2026-12-26_report.md) scored 45/52. After it, we stopped cutting long menus before the model saw them, and told Genie to treat a short request with a limit as an order. That fixed I09, I23, I37 and S07. I06 and I29 passed that day and missed this time.

Replies were slower than on 26 December, when p50 was 3.6 s. We haven't found out why.

The [December 21 report](./evals/latest_report.md) also says 47/52, but the grading was looser then, so don't compare the two. And zero violations in one run doesn't mean there will never be one.
