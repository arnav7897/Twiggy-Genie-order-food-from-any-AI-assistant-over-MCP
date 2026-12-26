# Twiggy Genie — Architecture

Design and walkthrough reference for the live Twiggy Genie deployment: **Vercel** (`web/`) + **AWS EC2 `t3.small`** (`caddy`, `api`, `mcp` Docker containers) + **Neon PostgreSQL**.

- **Web App:** https://twiggy-genie-order-food-from-any-ai-three.vercel.app/
- **API Base:** https://13.233.116.130.nip.io
- **MCP Endpoint:** https://13.233.116.130.nip.io/mcp

---

## 1. High-Level System Architecture

```mermaid
flowchart TD
  User["Browser User"] --> Vercel["Vercel (React 19 + Vite SPA · web/)"]
  Ext["External MCP Clients (Claude, Cursor, Inspector, Hidden Tests)"] -->|"POST /mcp + Bearer"| Caddy

  Vercel -->|"/api/* (REST + SSE)"| Caddy

  subgraph EC2["AWS EC2 t3.small (ap-south-1 · Docker Compose)"]
    Caddy["Caddy 2 (TLS · Auto HTTPS · flush_interval -1)"]
    API["api container (SERVICE_MODE=api :8080)"]
    MCP["mcp container (SERVICE_MODE=mcp :8080)"]

    Caddy -->|"default route"| API
    Caddy -->|"/mcp*"| MCP
  end

  subgraph Core["Shared Backend Layers (inside both api & mcp images)"]
    Genie["Genie Orchestrator (client only · src/genie/)"]
    Tools["8-Tool Stateless MCP Surface (src/mcp/)"]
    Policy["POLICY ENGINE (src/policy/ · L1–L5 guardrails)"]
    Domain["Domain Services (src/domain/ · auth, cart, orders, cnf)"]
    Cat["In-Memory Catalogue (120 restaurants · 3,000 dishes)"]
    LLM["LLM Gateway (semaphore 6 · 8 s timeout · fallback)"]

    API --> Genie
    Genie -->|"in-memory MCP client"| Tools
    MCP --> Tools
    API --> Domain
    Tools --> Domain
    Domain --> Policy
    Domain --> Cat
    Genie --> LLM
  end

  Domain --> Neon["Neon PostgreSQL (users, tokens, carts, confirmations, orders)"]
  LLM --> Groq["Groq (qwen/qwen3.8-27b)"]
  Groq -.->|"fallback"| Gemini["Gemini (gemini-3.8-flash)"]
  Gemini -.->|"fallback"| OR["OpenRouter (:free)"]
  Genie -.-> Weather["Open-Meteo (30-min city cache)"]
```

## 2. Layer & Dependency Rule (R5)

`src/domain/` and `src/policy/` **never** import from `src/genie/`. Enforced by ESLint `no-restricted-imports` and verified by `tests/lint-ban.test.ts`. Because hidden tests hit `POST /mcp` directly, every safety guard (diet ladder, allergen canonicalisation + synonyms, cart-scoped `exclude[]`, budget, `> ₹2,000` second ack, closed-restaurant check, prompt-injection sanitiser, and confirmation gate) lives below the tool boundary.

## 3. End-to-End User Flow

```mermaid
flowchart LR
  L["Landing (/)"] -->|"Launch guest sandbox"| G["Genie Workspace (/genie)"]
  L -->|"Sign in / Create account"| A["Auth Modal (/login, /signup)"]
  A --> G
  G -->|"First visit"| T["4-Step Tour (? Tour)"]
  G -->|"Search / Hinglish prompt"| R["Restaurant Cards (filtered)"]
  R -->|"View menu (direct REST)"| M["Menu Card (Add / - 1 +)"]
  M -->|"Syncs active_restaurant_id"| C["Live Cart Panel"]
  C -->|"Preview order"| P["Confirmation Ticket (cnf_*, 5-min TTL)"]
  P -->|"Yes, place order (>₹2k asks twice)"| O["Orders & Live SSE Tracking (/orders/:id)"]
  G -->|"Edit profile"| Pr["Guardrails Drawer (/profile)"]
  G -->|"MCP Trace (N)"| Tr["Dark Trace & Setup Drawer (/mcp-setup)"]
```

## 4. Genie Turn Flow & Binary Handoff (R1 & R2)

```mermaid
flowchart LR
  In["User Message"] --> Fast["Fast Paths (0 LLM: yes/no/cancel/track, preview my order, Show top restaurants, menu for R0xx/Name)"]
  Fast -->|"not fast-path"| Tagger["Hint Tagger R1 (allow-list only, text untouched)"]
  Tagger --> Parse["LLM #1 Parse (JSON: intent, confidence, actions)"]
  Parse --> Handoff{"Simple intent AND conf >= 0.8 AND 1 action?"}
  Handoff -->|"yes"| Planner["Deterministic Planner (search, add, set_qty, remove, track)"]
  Handoff -->|"no"| Loop["Bounded Tool Loop (max 4 steps, exclude normalized, deduped cards)"]
  Planner --> Tools["MCP Tools + Policy Engine"]
  Loop --> Tools
  Tools --> Out["Code-rendered Card + Natural Reply (LLM #2 <= 60 tok)"]
```

- `place_order` is **never** exposed to the planner or bounded loop. Only the confirm handler calls it after a whole-message affirmative (`yes` / `haan`) following a live preview.
- On `POST /api/chat`, the frontend passes `active_restaurant_id` when a menu is open so Genie always reasons against the currently viewed restaurant's real dishes (`lastDishes`).

## 5. Genie Conversation State Machine (UML State Diagram)

```mermaid
stateDiagram-v2
  [*] --> IDLE
  IDLE --> SEARCHING: search_restaurants / get_menu
  SEARCHING --> CART: add_to_cart
  CART --> CART: add / set_qty / remove
  CART --> PREVIEW: preview_order (issues cnf_*)
  PREVIEW --> HIGH_VALUE_ACK: yes AND total > 2000
  PREVIEW --> PLACED: yes AND total <= 2000 (place_order)
  HIGH_VALUE_ACK --> PLACED: 2nd yes (acknowledge_high_value=true)
  PREVIEW --> CART: cancel / deny / edit cart
  HIGH_VALUE_ACK --> CART: cancel / deny
  PLACED --> TRACKING: track_order / SSE
  PLACED --> IDLE: cancel_order
  TRACKING --> TRACKING: live SSE state push
```

## 6. Sequence Diagram — Full Ordering Flow

```mermaid
sequenceDiagram
  actor U as User
  participant W as Vercel Web (web/)
  participant A as API Container (Genie)
  participant M as In-Memory MCP
  participant P as Policy Engine
  participant D as Neon Postgres

  U->>W: "teekha veg bina moongphali"
  W->>A: POST /api/chat (Bearer + active_restaurant_id)
  A->>A: tagHints() -> exclude: ["peanut"] (text untouched)
  A->>M: search_restaurants(city, exclude)
  M->>P: Filter diet, allergens, IST open hours
  M-->>A: Safe restaurants + hidden_by_profile
  A-->>W: SSE tool_end + restaurant card + natural reply

  U->>W: Click "View menu"
  W->>A: GET /api/restaurants/:id/menu (Bearer)
  A->>P: filterMenuByPolicy(fullMenu) -> then limit
  A-->>W: Safe dishes + hidden_by_profile

  U->>W: Click "Add"
  W->>A: POST /api/cart/items
  A->>P: L2 hard block check
  A->>D: Save cart row
  A-->>W: Updated cart

  U->>W: Click "Preview order"
  W->>A: POST /api/chat ("preview my order")
  A->>M: preview_order() (0 LLM fast-path)
  M->>P: L3 live re-check (budget, open, >₹2,000)
  M->>D: Insert confirmations row (cnf_*, 5-min TTL)
  A-->>W: Preview confirmation card

  U->>W: Click "Yes, place order"
  W->>A: POST /api/chat ("yes")
  A->>M: place_order(confirmation_id)
  M->>D: Atomic UPDATE confirmations WHERE ISSUED -> INSERT orders
  A-->>W: Order placed card
  W->>A: GET /api/orders/:id/stream (SSE)
  A-->>W: Live computeState(order, now) ticks
```

## 7. Stateless Order Simulator (R4)

```mermaid
flowchart LR
  P["PLACED (t=0)"] -->|"t=1"| A["ACCEPTED (cancel allowed)"]
  A -->|"t=2"| Pr["PREPARING"]
  Pr -->|"2 + prep"| O["OUT_FOR_DELIVERY"]
  O -->|"2 + prep + travel"| D["DELIVERED"]
  P -.->|"cancelled_at <= now"| C["CANCELLED"]
  A -.->|"cancelled_at <= now"| C
```

- `computeState(order, now)` is a pure function of `(now - placed_at) * sim_speed`, per-order `prep_min`, `travel_min`, and `cancelled_at`.
- Zero `setInterval` writers or in-memory timers; container restarts cannot freeze orders.
- SSE streams tick every 1 s, send a snapshot on connect, emit only on state change, and send 15 s heartbeats (capped at 30 streams).
- Cancel runs inside a transaction with `SELECT ... FOR UPDATE` so parallel cancels yield one winner and one idempotent `CANCELLED`.

## 8. Confirmation Gate

```mermaid
flowchart LR
  Add["add_to_cart (L2 policy)"] --> Prev["preview_order (L3 re-check, issue cnf_*)"]
  Prev --> Row["Confirmation Row (user_id, cart_hash, total, 5-min TTL, ISSUED)"]
  Row --> Place["place_order(cnf_id) (atomic UPDATE ... WHERE ISSUED & valid)"]
  Place --> OK["ORDER PLACED"]
  Place --> E1["CONFIRMATION_REQUIRED / _NOT_FOUND"]
  Place --> E2["CONFIRMATION_EXPIRED"]
  Place --> E3["CONFIRMATION_STALE (cart edited)"]
  Place --> E4["CONFIRMATION_ALREADY_USED (+order_id)"]
  Place --> E5["HIGH_VALUE_CONFIRMATION_REQUIRED (> ₹2,000)"]
```

## 9. Database Schema (ER Diagram — `src/db/schema.sql`)

```mermaid
erDiagram
  RESTAURANTS ||--o{ DISHES : serves
  USERS ||--o{ TOKENS : owns
  USERS ||--o| CARTS : holds
  USERS ||--o{ CONFIRMATIONS : creates
  USERS ||--o{ ORDERS : places

  RESTAURANTS {
    text id PK
    text name
    text city
    text cuisine
    text description
    double lat
    double lng
    double rating
    text open_hours
    boolean is_open
    int price_band
  }

  DISHES {
    text id PK
    text restaurant_id FK
    text name
    text veg_type
    boolean jain_friendly
    int spice_level
    text[] allergens
    int price
    int prep_minutes
    double rating
  }

  USERS {
    uuid id PK
    text email UK
    text password_hash
    text name
    text diet
    text[] allergens
    text city
    double lat
    double lng
    int budget
    boolean is_eval
    timestamptz created_at
  }

  TOKENS {
    text token_hash PK
    uuid user_id FK
    timestamptz expires_at
    timestamptz created_at
  }

  CARTS {
    uuid user_id PK
    text restaurant_id
    jsonb items
    text[] exclusions
    int version
    timestamptz updated_at
  }

  CONFIRMATIONS {
    text id PK
    uuid user_id FK
    text cart_hash
    int total_payable
    text state
    uuid order_id
    timestamptz expires_at
    timestamptz created_at
  }

  ORDERS {
    uuid id PK
    uuid user_id FK
    text restaurant_id
    jsonb items
    int subtotal
    int delivery_fee
    int taxes
    int total_payable
    timestamptz placed_at
    double sim_speed
    int prep_min
    int travel_min
    timestamptz cancelled_at
    text idempotency_key
  }
```

## 10. Concurrency Controls & Memory Budget (R3)

| Control | Rule | Prevents |
|---|---|---|
| LLM Gateway | Semaphore of 6 in-flight, FIFO queue, 8 s timeout, fallback (`groq` → `gemini` → `openrouter`) | Free-tier 429 cascades |
| Password Hashing | Node `crypto.scrypt` (`N=2^14, r=8, p=5`, ~16 MiB), max 2 concurrent, queue 20 → `429 AUTH_BUSY` | OOM kill on signup bursts |
| Database | Pool max 8; 1 tx per write; row version / advisory lock on cart; `FOR UPDATE` on cancel | Lost cart updates, cancel races |
| Abuse Limits | 60 req/min/token, per-IP limit on `/api/eval/token`, 30 SSE cap, 25 s timeout, 24 h eval purge | Noisy neighbours, table bloat |

**Live container footprint (`compose.yaml` on EC2 `t3.small` 2 GiB):**
- `api` container: `mem_limit: 512m`, `NODE_OPTIONS=--max-old-space-size=384` (observed ~90 MB RSS idle).
- `mcp` container: `mem_limit: 512m`, `NODE_OPTIONS=--max-old-space-size=384`.
- `caddy` container: `mem_limit: 256m` (automatic HTTPS on `13.233.116.130.nip.io`).
