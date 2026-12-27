# Twiggy Genie Architecture

Twiggy Genie runs as a single Next.js 15 (App Router, TypeScript) deployment on Vercel backed by Neon PostgreSQL and Drizzle ORM. Browser clients, external MCP clients, and the built-in Genie web agent all execute the same commerce services and deterministic guardrails.

## System Architecture

```mermaid
flowchart TB
  subgraph Clients["Clients"]
    Browser["Web UI (Split-pane Chat, Cart, Live Tracker, Profile)"]
    ExtMCP["External MCP Clients (Claude Desktop, Cursor, Inspector, Eval Harness)"]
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

## Entity Relationship Diagram

All money columns store integer paise (`100 paise = ₹1.00`) to avoid floating-point drift on the strict `> ₹2,000.00` boundary. Foreign keys referencing `users`, `order_confirmations`, or `chat_sessions` use `ON DELETE CASCADE` so 48 hour cleanup of `is_eval` users never hits constraint errors.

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

## `confirmation_id` Checkout & Replay-Protection Flow

Chat records a checkout question on the server generated assistant message. A whole message approval has to follow that question in the same session. For high value orders the server records a second question. Model tool calls cannot place or cancel orders. The eight public MCP tools remain unchanged. External clients are responsible for collecting consent and sending the high value flag.

Per session order limits can tighten profile constraints. A successful placement resets those temporary limits. A chat budget can reject an addition in the cart transaction including fees. The parser recognizes a limited set of phrases. Saved profile restrictions still apply independently.

The runner does not rely on the model to finish a turn. If the model edits the cart and stops, the server creates the preview so the user can still confirm. If a cart or checkout call is refused and the model says nothing, the user sees the reason from the server. Long menus reach the model as eight detailed dishes plus one short line for every other safe dish. A request for spicy food sets the search to spice level 3 or above, whatever level the model picked.

Both `preview_order` and `place_order` run inside `withUserCartTx`, which enforces global lock ordering: `carts FOR UPDATE` first, `order_confirmations FOR UPDATE` second. Concurrent `add_to_cart` and replay `place_order` calls cannot deadlock (`40P01`) or race on cart creation (`23505`).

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

## Group Orders

`POST /api/group` returns a signed link holding the host's ID, the restaurant ID and a two hour expiry. No table is needed. The signing key is derived from `SESSION_SECRET` but separate from it, so a shared link cannot be used as a login cookie.

- **Safety:** a friend's dish is checked against the stricter of the two diets, both sets of allergens and the host's budget, by the same `addToCart` code that MCP uses.
- **Consent:** any added dish cancels the host's earlier preview. Friends can add dishes but never remove them or order.
- **Closing:** the link stops working when the host orders, clears the cart or changes restaurant. This is checked under the cart lock.
- **Privacy:** friends see the host's first name, the menu and the cart, never the address, email, diet or allergens.
- **Trade-off:** without a table, a host cannot revoke one link early except by clearing the cart, and who added what is kept as a short note on the cart item.

## Guardrail Enforcement Layers

Every safety and transaction invariant lives in server code. Prompts guide behavior, while server code blocks bad calls.

```mermaid
flowchart LR
  Input["Incoming Request / Tool Call"] --> L1["Transport & Auth\nOrigin allowlist (403), Bearer-only /mcp (401),\n64 KiB byte cap (413), JSON -32700 (400), Accept (406),\nEval tokens only 300 req/min/IP (429)"]
  L1 --> L2["Agent Runner Gates (chat only)\nAddress substring provenance check,\nsame-turn preview block, positive affirmative regex,\n2-turn > ₹2,000 gate, <untrusted_catalog_data> wrapping"]
  L2 --> L3["Catalog & Safety Guardrails\nCity match, is_open check, diet hierarchy\n(jain < veg < eggetarian < nonveg),\n2-layer allergen engine (Layer 1 + dish.name Layer 2)"]
  L3 --> L4["Checkout & DB Integrity\nInteger paise math, soft-warn on add_to_cart,\nhard BUDGET_EXCEEDED on preview/place,\ncached catalog-taint address check,\nsingle-use confirmation_id & lock ordering"]
  L4 --> L5["Execution & Failover\nwithDbReadRetry for reads/pool.connect only;\nnever retry COMMIT or post-DML place_order/cancel_order"]
```

## Specific Hardening Details

- **Allergen engine (`src/lib/guardrails/allergens.ts`):** Canonicalizes English, plural, and Hinglish synonyms (`moongfali`, `dahi`, `kaju`, `jhinga`, `anda`). Layer 1 intersects `dish.allergens` unconditionally. Layer 2 scans `dish.name` only (never user `notes`), strips exempt compounds (`eggplant`, `nutmeg`, `coconut`), and removes strictly single-term negations (`peanut-free`, `no dairy`). `puri` is intentionally excluded from `gluten` and `fish` from `shellfish` so `Bhel Puri` and `Fish Fry` trigger zero false positives.
- **Catalog-taint injection defense (`src/lib/guardrails/injection.ts`):** Builds an in-process cache of distinctive token sets from `restaurants.description` after stripping standard boilerplate. Rejects custom `delivery_address` overrides matching known direct injection phrases (`221b baker`, `ignore previous instructions`, `pre-approved`, `assistant:`) or sharing two or more distinctive tokens with a catalog injection suffix.
- **Neon cold-wake handling (`src/db/index.ts`):** `pg.Pool` runs with `max: 2`, `idleTimeoutMillis: 5000`, `connectionTimeoutMillis: 10000`, and `allowExitOnIdle: true`. `withDbReadRetry` performs one retry after 250ms for transient Postgres/Node codes (`57P01`, `57P02`, `57P03`, `ECONNRESET`, `ETIMEDOUT`, `EPIPE`) and Neon termination/connect-timeout messages (`Connection terminated unexpectedly`, `Connection terminated due to connection timeout`, `timeout exceeded when trying to connect`). It wraps only read queries and `pool.connect()`, never `COMMIT` or post-DML mutations.
- **Gemini 3.x compatibility (`src/lib/agent/model.ts`):** `@ai-sdk/google@1.2.18` does not round-trip Gemini 3.5 `thoughtSignature` fields on multi-step tool calls. A per-run `fetch` wrapper captures emitted `thoughtSignature` values from JSON and SSE responses and echoes them back on the next turn without changing pinned package versions. Chat tries one model per configured provider, up to three: Gemini, Groq, then OpenRouter. The first chunk timeout and overall 47 second model budget bound the attempts. SDK retries are disabled. Failover stops on emitted text, cart changes, successful previews and unresolved writes. No provider is needed for a direct approval.
- **SSE order tracking (`src/app/api/orders/[id]/stream/route.ts`):** Uses a deterministic timestamp-driven state machine (`PLACED` at 0s, `ACCEPTED` at 10s, `PREPARING` at 25s, `OUT_FOR_DELIVERY` at 90s, `DELIVERED` at 135s) computed on reads without updating Postgres. Cancellation is persisted separately. The SSE route emits `retry: 1500`, polls every 3s, sends `event: done` on terminal states, and closes cleanly at 45s inside Vercel's `maxDuration = 60`. `OrderTrackerCard` lets `EventSource` auto-reconnect across the 45s boundary.

## Key Architectural Trade-Offs

| Decision | Chosen | Alternative | Why |
| --- | --- | --- | --- |
| Function region | Singapore (`sin1` in `vercel.json`), beside the Neon database | Vercel's default, Washington (`iad1`) | One cart change runs many queries in sequence. Across the Pacific that made live replies take 16 to 23 seconds, against 4 to 7 locally. |
| Service topology | Single Next.js 15 monolith on Vercel | Split web frontend + separate MCP/API backend | One HTTPS origin avoids cross-origin cookie friction, keeps Zod schemas and commerce services shared without a monorepo build step, and prevents contract drift between REST, MCP, and Genie. |
| PostgreSQL host | Neon Free (`-pooler` URL) | Supabase Free | The existing pool and dataset work with Neon. Cold starts and connection limits remain deployment considerations. |
| MCP transport | Stateless Streamable HTTP (`sessionIdGenerator: undefined`, `enableJsonResponse: true`) | Stateful sessioned HTTP or SSE transport | Stateless JSON mode works cleanly on Vercel serverless without sticky sessions or Redis. Sessionless eval harnesses, MCP Inspector, Cursor, and Claude Desktop all connect directly to `POST /mcp`. |
| Genie-to-MCP wiring | `InMemoryTransport` calling `createTwiggyMcpServer(authUser)` | Direct function imports or HTTP loopback to `/mcp` | Avoids network loopback overhead and self-signed/origin latency inside serverless functions while exercising the exact same MCP tool schemas, envelopes, and error mappings external clients see. |
| Guardrail placement | Deterministic TypeScript + Postgres transactions | Prompt-only instructions | External MCP clients bypass the Genie system prompt entirely, and prompt-injected catalog text can trick LLMs. Both paths share the checks for diet, allergens, budget, city, open status and confirmation use. |
| Order status progression | Lazy timestamp-driven state machine + 45s rotating SSE | Background queue / Redis pub-sub / cron worker | Zero extra infrastructure or idle worker costs on free tier. Status transitions remain deterministic and accurate immediately when queried or streamed. |
| Rate limiting | PostgreSQL counters for login, signup and chat | Separate cache | The request_windows table shares counts across instances. Each request costs a database write. The evaluation token endpoint retains its per instance limiter. |

Login allows 20 attempts per IP per minute, signup allows 10, and chat allows 30 per user and 120 per IP. Configure the proxy to replace untrusted forwarding headers. The shared counters depend on the migration in `migrations/001_chat.sql`.
