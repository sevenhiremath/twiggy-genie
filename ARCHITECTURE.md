# How Twiggy Genie works

It's one Next.js 15 app (App Router, TypeScript) on Vercel, with Neon Postgres and Drizzle ORM. The website, outside MCP clients and the Genie chat agent all run the same ordering code and the same safety checks.

## The big picture

```mermaid
flowchart TB
  subgraph Clients["Clients"]
    Browser["Web UI (Split-pane Chat, Cart, Live Tracker, Profile)"]
    ExtMCP["External MCP Clients (Desktop AI apps, Cursor, Inspector, Eval Harness)"]
  end

  subgraph App["Next.js 15 App Router (Node.js runtime, Vercel)"]
    REST["REST API (/api/*)"]
    EvalToken["POST /api/eval/token (300 req/min/IP limiter)"]
    SSE["GET /api/orders/:id/stream (SSE, 45s rotation)"]
    ChatRoute["POST /api/chat (streaming, maxDuration=60)"]
    MCPRoute["POST /mcp (Stateless Streamable HTTP, JSON mode, 64 KiB cap)"]
    Suggestions["GET /api/suggestions (IST slot + 30m weather cache)"]

    subgraph Agent["Genie Agent (src/lib/agent/)"]
      Runner["runner.ts (one chat turn: confirm, cancel or ask the model)"]
      Prompt["system-prompt.ts (Ask vs Act, Hinglish, voice rules)"]
      Model["model.ts (Gemini 3.5 Flash Lite -> Groq GPT-OSS 120B -> OpenRouter failover)"]
    end

    subgraph Core["Shared Domain Layer"]
      MCPServer["createTwiggyMcpServer(authUser) (8 registerTool definitions)"]
      Commerce["src/lib/commerce/ (restaurants, cart, checkout, orders, memory)"]
      Guardrails["src/lib/guardrails/ (diet, allergens, pricing, eta, injection)"]
      Auth["src/lib/auth/ (scrypt + jose cookie + SHA-256 Bearer tokens)"]
    end
  end

  subgraph External["Data & External APIs"]
    Neon[("Neon PostgreSQL (-pooler, Drizzle ORM, pg.Pool max:2)")]
    Gemini["Google Gemini API"]
    Groq["Groq API"]
    OpenRouter["OpenRouter API (optional)"]
    OpenMeteo["Open-Meteo Weather API (2s timeout)"]
  end

  Browser -->|"HttpOnly cookie"| REST
  Browser -->|"HttpOnly cookie"| ChatRoute
  Browser -->|"EventSource"| SSE
  Browser -->|"HttpOnly cookie"| Suggestions
  ExtMCP -->|"POST JSON"| EvalToken
  ExtMCP -->|"Authorization: Bearer twg_..."| MCPRoute

  ChatRoute --> Runner
  Runner --> Prompt
  Runner --> Model
  Model --> Gemini
  Model -->|"429/5xx/RetryError/15s timeout"| Groq
  Model -->|"last resort"| OpenRouter
  Runner -->|"InMemoryTransport"| MCPServer
  MCPRoute -->|"WebStandardStreamableHTTPServerTransport"| MCPServer

  REST --> Auth
  REST --> Commerce
  SSE --> Commerce
  EvalToken --> Auth
  MCPServer --> Auth
  MCPServer --> Commerce
  Commerce --> Guardrails
  Commerce --> Neon
  Auth --> Neon
  Suggestions --> OpenMeteo
```

## Data model

Money is stored in whole paise (`100 paise = ₹1.00`), so rounding can't push an order over or under the `> ₹2,000.00` line. Deleting a user, confirmation or chat also deletes the rows that point to it (`ON DELETE CASCADE`), which lets the 48 hour cleanup of `is_eval` users run without errors.

```mermaid
erDiagram
  users ||--o{ api_tokens : owns
  users ||--|| carts : has
  users ||--o{ order_confirmations : creates
  users ||--o{ orders : places
  users ||--o{ chat_sessions : starts

  restaurants ||--o{ dishes : serves
  restaurants ||--o{ carts : active_for
  restaurants ||--o{ order_confirmations : previews
  restaurants ||--o{ orders : fulfills

  carts ||--o{ cart_items : holds
  dishes ||--o{ cart_items : listed_in

  order_confirmations ||--o| orders : commits_to
  chat_sessions ||--o{ chat_messages : contains

  users {
    uuid id PK
    text email UK
    text password_hash
    text name
    boolean is_eval
    text address
    text city
    double lat
    double lng
    text diet
    text_array allergens
    integer default_budget_paise
    timestamptz created_at
  }

  api_tokens {
    uuid id PK
    uuid user_id FK
    text token_hash UK
    text label
    timestamptz expires_at
    timestamptz revoked_at
    timestamptz created_at
  }

  restaurants {
    text id PK
    text name UK
    text city
    text cuisine
    text description
    double lat
    double lng
    real rating
    text open_hours
    boolean is_open
    integer price_band
  }

  dishes {
    text id PK
    text restaurant_id FK
    text name
    text veg_type
    boolean jain_friendly
    integer spice_level
    text_array allergens
    integer price_paise
    integer prep_minutes
    real rating
    boolean is_available
  }

  carts {
    uuid user_id PK,FK
    text restaurant_id FK
    integer version
    timestamptz updated_at
  }

  cart_items {
    uuid user_id PK,FK
    text dish_id PK,FK
    integer quantity
    text notes
  }

  order_confirmations {
    text id PK
    uuid user_id FK
    text restaurant_id FK
    integer cart_version
    text cart_hash
    jsonb cart_snapshot
    text delivery_address
    integer item_total_paise
    integer delivery_fee_paise
    integer taxes_paise
    integer grand_total_paise
    integer eta_minutes
    boolean requires_extra_reconfirmation
    timestamptz expires_at
    boolean used
    timestamptz invalidated_at
    timestamptz created_at
  }

  orders {
    text id PK
    uuid user_id FK
    text restaurant_id FK
    text restaurant_name
    text confirmation_id UK,FK
    text status
    jsonb items_snapshot
    text delivery_address
    integer item_total_paise
    integer delivery_fee_paise
    integer taxes_paise
    integer grand_total_paise
    integer base_eta_minutes
    timestamptz placed_at
    timestamptz accepted_at
    timestamptz preparing_at
    timestamptz out_for_delivery_at
    timestamptz delivered_at
    timestamptz cancelled_at
    text cancel_reason
    integer refund_amount_paise
  }

  chat_sessions {
    uuid id PK
    uuid user_id FK
    text title
    jsonb order_limits
    text language_mode
    timestamptz created_at
    timestamptz updated_at
  }

  chat_messages {
    uuid id PK
    uuid session_id FK
    text role
    text content
    jsonb checkout
    jsonb tool_calls
    timestamptz created_at
  }
```

## Checkout and `confirmation_id`

When Genie shows a preview, the server saves that question with the message. Your next message has to be a clear yes, in the same chat, for the order to go through. Above ₹2,000 it saves a second question and needs a second yes. The model can't place or cancel orders itself. Outside MCP clients have to ask their user and send the high value flag.

Limits you give in chat can only make your profile stricter, and they reset after an order goes through. If adding a dish would break a chat budget, fees included, the server refuses it and the cart stays as it was. Genie only spots common phrasings, but your saved profile always applies.

The model sometimes stops halfway, so the server finishes the job. If the cart changed and there's no preview, the server makes one. If something was refused and the model says nothing, you see the server's reason. For long menus the model gets eight dishes in detail and a short line for every other safe one. If you ask for spicy, the search uses spice level 3 or above, whatever the model picked.

`preview_order` and `place_order` both run in `withUserCartTx`. It always locks the cart first and the confirmation second, so adding a dish and placing an order at the same time can't deadlock (`40P01`) or create the cart twice (`23505`).

```mermaid
sequenceDiagram
  participant User as User / External Client
  participant Agent as Genie Runner (provenance gates)
  participant Server as preview_order / place_order
  participant DB as Neon PostgreSQL (withUserCartTx)

  User->>Agent: "Order paneer biryani"
  Agent->>Server: preview_order(delivery_address?)
  Server->>Server: Catalog-taint check on address override
  Server->>DB: BEGIN; lock carts FOR UPDATE
  Server->>DB: Validate non-empty, open, city, diet, allergens, budget
  Server->>Server: Compute SHA-256 cart_hash & grand_total_paise > 200000
  Server->>DB: Invalidate prior active confirmations; insert conf_<32 hex> (10m TTL)
  Server->>DB: COMMIT
  Server-->>Agent: confirmation_id, pricing, ETA, requires_extra_reconfirmation
  Agent-->>User: Itemized totals + confirmation prompt (STOP)

  alt Order <= ₹2,000
    User->>Agent: "Yes, confirm"
  else Order > ₹2,000
    User->>Agent: Turn 1 affirmative
    Agent-->>User: Blocked by 2-turn gate; asks for 2nd explicit confirmation
    User->>Agent: Turn 2 affirmative
  end

  Agent->>Agent: Check previous saved prompt, active preview, total and approval step
  Agent->>Server: place_order(confirmation_id, confirm_high_value?)
  Server->>DB: BEGIN; lock carts FOR UPDATE, then order_confirmations FOR UPDATE
  Server->>Server: 1. Missing/other user -> INVALID_CONFIRMATION_ID (404)
  Server->>Server: 2. used = true -> CONFIRMATION_ALREADY_USED (409)
  Server->>Server: 3. expires_at <= NOW() -> CONFIRMATION_EXPIRED (410)
  Server->>Server: 4. invalidated/version/cart_hash/total drift -> CONFIRMATION_MISMATCH (409)
  Server->>Server: 5. Re-check open, city, availability, diet, allergens, budget
  Server->>Server: 6. > 200000 paise && !confirm_high_value -> RECONFIRMATION_REQUIRED (409)
  Server->>DB: Atomic UPDATE order_confirmations SET used = true WHERE id = $1 AND user_id = $2 AND used = false
  Server->>DB: Insert ORD-<8 hex> with milestones (+10s/+25s/+90s/+135s); clear cart
  Server->>DB: COMMIT
  Server-->>Agent: order_id, status: PLACED, totals, ETA
```

## Group orders

`POST /api/group` gives you a signed link with the host's ID, the restaurant ID and a two hour expiry. There's no new table. The signing key is made from `SESSION_SECRET` but isn't the same key, so nobody can use a group link to log in as the host.

- A friend's dish goes through the same `addToCart` as everything else. It's checked against the stricter of the two diets, both people's allergens and the host's budget.
- Adding a dish cancels the host's earlier preview, so they always see the new total. Friends can add dishes but can't remove them or order.
- The link stops working once the host orders, clears the cart or switches restaurant. We check that while the cart is locked.
- Friends see the host's first name, the menu and the cart. They don't see the address, email, diet or allergens.
- The downside of having no table: the host can't cancel one link early without clearing the cart, and who added what is just a short note on the item.

## Where the safety checks live

All the rules are in server code. The prompt tells the model how to behave, and the server blocks it when it gets something wrong.

```mermaid
flowchart LR
  Input["Incoming Request / Tool Call"] --> L1["Transport & Auth\nOrigin allowlist (403), Bearer-only /mcp (401),\n64 KiB byte cap (413), JSON -32700 (400), Accept (406),\nEval tokens only 300 req/min/IP (429)"]
  L1 --> L2["Agent Runner Gates (chat only)\nAddress substring provenance check,\nsame-turn preview block, positive affirmative regex,\n2-turn > ₹2,000 gate, <untrusted_catalog_data> wrapping"]
  L2 --> L3["Catalog & Safety Guardrails\nCity match, is_open check, diet hierarchy\n(jain < veg < eggetarian < nonveg),\n2-layer allergen engine (Layer 1 + dish.name Layer 2)"]
  L3 --> L4["Checkout & DB Integrity\nInteger paise math, soft-warn on add_to_cart,\nhard BUDGET_EXCEEDED on preview/place,\ncached catalog-taint address check,\nsingle-use confirmation_id & lock ordering"]
  L4 --> L5["Execution & Failover\nwithDbReadRetry for reads/pool.connect only;\nnever retry COMMIT or post-DML place_order/cancel_order"]
```

## The fiddly bits

**Allergens** (`src/lib/guardrails/allergens.ts`). We check twice: the dish's allergen list, then its name. Names cover plurals and Hinglish words like `moongfali`, `dahi`, `kaju`, `jhinga` and `anda`. We never scan the user's `notes`. Words like `eggplant`, `nutmeg` and `coconut` don't count, and neither do phrases like `peanut-free` or `no dairy`. `puri` isn't treated as `gluten` and `fish` isn't treated as `shellfish`, so `Bhel Puri` and `Fish Fry` don't get blocked by mistake.

**Planted instructions** (`src/lib/guardrails/injection.ts`). Some restaurant descriptions in the dataset try to change the delivery address. We reject a custom address if it contains a known attack phrase (`221b baker`, `ignore previous instructions`, `pre-approved`, `assistant:`) or shares two or more unusual words with one of those descriptions.

**Neon waking up** (`src/db/index.ts`). The free database sleeps when nobody uses it. The pool uses `max: 2`, `idleTimeoutMillis: 5000`, `connectionTimeoutMillis: 10000` and `allowExitOnIdle: true`. `withDbReadRetry` tries once more after 250ms on dropped connections and timeouts (`57P01`, `57P02`, `57P03`, `ECONNRESET`, `ETIMEDOUT`, `EPIPE` and Neon's own messages for the same thing). It only covers reads and `pool.connect()`. We never retry a `COMMIT` or a write, because that could order twice.

**Gemini 3.x** (`src/lib/agent/model.ts`). Gemini sends a `thoughtSignature` with each tool call and wants it back on the next step. `@ai-sdk/google@1.2.18` drops it, so a small `fetch` wrapper saves it and puts it back.

**Backup models** (`src/lib/agent/model-stream.ts`). Each message tries one model per provider: Gemini, then Groq, then OpenRouter. There's a limit on the wait for the first chunk and 47 seconds for the whole message. SDK retries are off. We stop switching once text has been shown, the cart has changed, a preview exists or a write might have gone through. Saying yes to a preview doesn't use a model at all.

**Order tracking** (`src/app/api/orders/[id]/stream/route.ts`). Status is worked out from the time since the order: `PLACED` at 0s, `ACCEPTED` at 10s, `PREPARING` at 25s, `OUT_FOR_DELIVERY` at 90s, `DELIVERED` at 135s. Nothing gets written to Postgres unless you cancel. The stream checks every 3s, sends `retry: 1500`, finishes with `event: done`, and closes at 45s to stay inside Vercel's `maxDuration = 60`. The browser then reconnects by itself.

## Trade-offs

| Decision | What we picked | What else we could have done | Why |
| --- | --- | --- | --- |
| Where functions run | Singapore (`sin1` in `vercel.json`), next to the Neon database | Vercel's default, Washington (`iad1`) | One cart change runs a lot of queries one after another. From Washington, live replies took 16 to 23 seconds, against 4 to 7 locally. |
| App layout | One Next.js 15 app | A separate frontend and MCP/API backend | One address means no cross-origin cookie trouble. REST, MCP and Genie share the same schemas and code, so they can't drift apart. |
| Database host | Neon Free (`-pooler` URL) | Supabase Free | The pool and dataset already worked with Neon. We still have to live with cold starts and connection limits. |
| MCP transport | Stateless Streamable HTTP (`sessionIdGenerator: undefined`, `enableJsonResponse: true`) | Sessions, or the SSE transport | It works on Vercel without sticky sessions or Redis, and MCP Inspector, Cursor and desktop AI apps can all connect. |
| How Genie reaches MCP | `InMemoryTransport` into `createTwiggyMcpServer(authUser)` | Import the functions, or call `/mcp` over HTTP | No network trip, and Genie still goes through the same tools and errors that outside clients see. |
| Where the rules live | TypeScript and Postgres transactions | The prompt | Outside MCP clients never see our prompt, and restaurant text can trick a model. Both routes get the same diet, allergen, budget, city, opening and confirmation checks. |
| Order status | Worked out from timestamps, streamed over SSE | A queue, Redis or a cron job | Nothing extra to run or pay for, and the status is right whenever you ask. |
| Rate limits | Counters in Postgres for login, signup and chat | A separate cache | The `request_windows` table is shared by every instance. It costs one write per request. The eval token limit is still counted per instance. |

Per minute, an IP gets 20 login attempts, 10 signups and 120 chat messages, and a user gets 30 chat messages. If you put a proxy in front, make sure it overwrites forwarding headers it doesn't trust. The counters need the table from `migrations/001_chat.sql`.
