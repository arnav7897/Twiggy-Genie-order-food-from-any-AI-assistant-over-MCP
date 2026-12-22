# Twiggy Genie — Architecture

Design reference implementing `Twiggy_Genie_Architecture_and_Phase_Plan.pdf` (v2, AWS).

## 1. High-Level Topology (Figure 1)

```mermaid
flowchart TD
  Web["Genie Web App (React SPA)"] -->|"/api/chat (SSE) + REST"| API
  Ext["External MCP Clients (Claude, Cursor, Inspector, Hidden Tests)"] -->|"POST /mcp + Bearer"| MCP

  subgraph Container["ONE Stateless Docker Container (EC2 t3.small)"]
    Genie["Genie Orchestrator (client only)"]
    MCP["MCP Server (POST /mcp, stateless)"]
    API["Commerce REST API (/api/*, /healthz)"]
    Domain["Domain Service + POLICY ENGINE (all guardrails)"]
    Cat["In-Memory Catalogue (120 restaurants, 3,000 dishes)"]
    Cache["Caches (LRU search 60s, token->user 60s)"]
    LLM["LLM Gateway (semaphore 6, 8s timeout, fallback)"]

    Genie -->|"in-memory MCP client"| MCP
    Genie --> LLM
    MCP --> Domain
    API --> Domain
    Domain --> Cat
    Domain --> Cache
  end

  Domain --> RDS["Amazon RDS PostgreSQL (db.t4g.micro)"]
  LLM --> Providers["Gemini Flash -> Groq -> OpenRouter :free"]
  Domain -.-> Weather["Open-Meteo (cached 30 min)"]
```

## 2. Layer & Dependency Rule (R5)

`src/domain/` and `src/policy/` **never** import from `src/genie/`. Enforced by ESLint `no-restricted-imports` in CI and verified by `tests/lint-ban.test.ts`. Because hidden tests hit `POST /mcp` directly, every safety guard (diet ladder, allergen canonicalisation + synonyms, cart-scoped `exclude[]`, budget, ₹2,000 ack, closed-restaurant check, prompt-injection sanitiser, and confirmation gate) lives below the tool boundary.

## 3. Genie Turn Flow & Binary Handoff (Figure 3 · R1 & R2)

```mermaid
flowchart LR
  In["User Message"] --> Router["Router (exact whole-msg yes/no/cancel/track, 0 LLM)"]
  Router -->|"not fast-path"| Tagger["Hint Tagger R1 (allow-list only, text untouched)"]
  Tagger --> Parse["LLM #1 Parse (JSON: intent, confidence, actions)"]
  Parse --> Handoff{"Simple intent AND conf >= 0.8 AND 1 action?"}
  Handoff -->|"yes"| Planner["Deterministic Planner (search, add, set_qty, remove, track)"]
  Handoff -->|"no"| Loop["Bounded Tool Loop (max 4 steps, state-limited tools)"]
  Planner --> Tools["MCP Tools + Policy Engine"]
  Loop --> Tools
  Tools --> Out["Code-rendered Card + LLM #2 Narrator (<= 60 tok)"]
```

- `place_order` is **never** exposed to the planner or bounded loop. Only the confirm handler calls it after a whole-message affirmative following a live preview.

## 4. Stateless Order Simulator (Figure 2 · R4)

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

## 5. Confirmation Gate (Figure 4)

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

## 6. Concurrency Controls & Memory Budget (R3)

| Control | Rule | Prevents |
|---|---|---|
| LLM Gateway | Semaphore of 6 in-flight, FIFO queue, 8 s timeout, fallback chain | Free-tier 429 cascades |
| Password Hashing | Node `crypto.scrypt` (`N=2^14, r=8, p=5`, ~16 MiB), max 2 concurrent, queue 20 → `429 AUTH_BUSY` | OOM kill on signup bursts |
| Database | Pool max 8; 1 tx per write; row version / advisory lock on cart; `FOR UPDATE` on cancel | Lost cart updates, cancel races |
| Abuse Limits | 60 req/min/token, per-IP limit on `/api/eval/token`, 30 SSE cap, 25 s timeout, 24 h eval purge | Noisy neighbours, table bloat |

**Memory budget (target: `t3.small` 2 GiB, container limit 1 GiB):** OS + Docker 300–400 MB, Node heap cap 512 MB (`NODE_OPTIONS=--max-old-space-size=512`), catalogue index 20–40 MB, scrypt 32 MB peak, SSE < 10 MB.
