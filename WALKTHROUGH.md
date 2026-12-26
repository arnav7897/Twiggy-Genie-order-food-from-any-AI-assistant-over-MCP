# Twiggy Genie — Round 2 AI Walkthrough Guide

Concise, concrete technical reference for every design decision, mechanism, failure fixed, and likely question in the Round 2 AI walkthrough. Every claim maps directly to code in this repository.

**Live URLs**
- Web app (Vercel): https://twiggy-genie-order-food-from-any-ai-three.vercel.app/
- API base (EC2 + Caddy TLS): https://13.233.116.130.nip.io
- MCP endpoint (stateless Streamable HTTP): https://13.233.116.130.nip.io/mcp
- Health check: https://13.233.116.130.nip.io/healthz

---

## 1. 30-Second Pitch

Twiggy Genie is a guardrail-first food-ordering platform over **120 restaurants and 3,000 dishes** across 6 Indian cities. It exposes **one tool layer** (8 Zod-typed MCP tools) through **two front doors**: the Genie web app (`POST /api/chat` via an in-memory MCP client) and external MCP clients (`POST /mcp` directly, bypassing Genie). Every safety rule (diet ladder, Hinglish allergen synonyms, `exclude[]`, budget, `> ₹2,000` second confirmation, closed restaurants, prompt-injection sanitisation, and atomic `cnf_*` checkout) lives **in code below the tool boundary**, never in prompts.

---

## 2. Core System Decisions (What / Why / Trade-off)

| Decision | Choice Made | Why (Concrete Reason) | Trade-off | Where in Code |
|---|---|---|---|---|
| **Safety boundary (R5)** | Policy Engine below MCP tools | Hidden evals hit `POST /mcp` directly without Genie. Putting guards in prompts or orchestrator leaves the MCP door unprotected. | Slightly more plumbing in `domain/` and `mcp/`; zero bypass possible. | `src/policy/`, ESLint `no-restricted-imports`, `tests/lint-ban.test.ts` |
| **Agent orchestration (R2)** | Single binary handoff after LLM #1 | Two overlapping orchestrators (planner + ReAct) double edge cases. Rule: `planner` iff valid JSON AND `intent ∈ {search, add_item, set_quantity, remove_item, track}` AND `confidence >= 0.8` AND `actions.length === 1`; else bounded 4-step `loop`. | Complex turns take 2–4 LLM calls instead of 1; deterministic routing for `85%` of turns. | `src/genie/handoff.ts`, `src/genie/orchestrator.ts` |
| **Order placement gate** | Atomic SQL `cnf_*` confirmation row | Models can be talked or injected into calling `place_order`. `place_order` is **never** in the planner or loop tool list; only the confirm handler calls it after a whole-message `yes`/`haan` following a live preview. | One extra round trip before placing an order; mathematically prevents unconfirmed/duplicate orders. | `src/domain/confirmation.ts`, `src/genie/orchestrator.ts` |
| **Hinglish handling (R1)** | Non-destructive allow-list hint tagger | Find-and-replace regex corrupts English (`"do you have"` → `"2 you have"`, `"chargrilled"` → `"4grilled"`). Hindi `"do"` also means *"give"*. | Relies on LLM #1 for ambiguous numerals (`do`, `char`, `teen`); zero false rewrites. | `src/genie/tagger/hinglish.ts` |
| **Password hashing (R3)** | Node built-in `crypto.scrypt` | `argon2id` defaults can OOM a `t3.small` under signup bursts. `scrypt` (`N=2^14, r=8, p=5`, ~16 MiB/hash), max **2 concurrent**, queue **20**, then `429 AUTH_BUSY`. Bearer tokens use random 256-bit values hashed with SHA-256 (no scrypt on hot path). | Slightly slower under >2 concurrent signups; zero native addons, zero OOM kills. | `src/domain/auth.ts` |
| **Order lifecycle (R4)** | Pure function `computeState(order, now)` | In-memory `setInterval` timers freeze orders on container restart and drift across instances. Postgres stores `placed_at`, per-order `sim_speed`, `prep_min`, `travel_min`, `cancelled_at`. | SSE ticks every 1 s per open stream to detect transitions; restarts never lose or freeze state. | `src/domain/orders.ts` |
| **Hot-path data** | In-memory `CatalogueIndex` at boot | 120 restaurants + 3,000 dishes fit in ~20–40 MB RAM. Search, menu filtering, ETA math, and policy filtering run in ~1–5 ms with **0 DB queries**. | Requires container restart if catalogue data changes; Postgres holds only dynamic user/cart/order state. | `src/domain/catalogue.ts` |
| **MCP transport** | Stateless Streamable HTTP | Zero session affinity, zero sticky load balancing, zero orphaned session memory leaks on EC2. | `GET /mcp` returns `405` (no server-initiated SSE stream on MCP); every `POST /mcp` is self-contained. | `src/mcp/server.ts`, `src/api/app.ts` |
| **Deployment split** | Vercel (`web/`) + EC2 (`caddy`, `api`, `mcp`) + Neon Postgres | Separates static frontend CDN from backend containers; `SERVICE_MODE=api` and `SERVICE_MODE=mcp` isolate REST/Genie from raw `/mcp` traffic while sharing one Docker image. Caddy provides automatic HTTPS + `flush_interval -1` for SSE. | Cross-origin requests require `CORS_ORIGINS` config; CloudFront can replace Caddy later with `ORIGIN_SECRET`. | `compose.yaml`, `Caddyfile`, `web/vercel.json` |

---

## 3. Token Saving & Latency Engineering

How we keep simple turns fast and token usage flat even in long conversations:

1. **Zero-LLM Fast Paths (0 tokens, ~1–5 ms):**
   - Exact whole-message router (`yes`, `haan`, `no`, `nahi`, `cancel`, `track`, anchored `make it 2`).
   - Direct `preview my order` / `preview order` / `preview` / `checkout` → calls `preview_order` directly (issues `cnf_*`, never accidentally calls `view_cart`).
   - Direct generic browse (`RESET_SEARCH_REGEX`: `"Show top restaurants"`, `"what's open"`, `"clear filters"`) → calls `search_restaurants({ city, limit: 5 })` with no stale `query`/`cuisine`.
   - Direct menu lookup (`"show menu for R031"` or `"Show menu for <Name>"`) → calls `get_menu` directly.
   - UI buttons **View menu** (`GET /api/restaurants/:id/menu`), **Add / − 1 +** (`POST/PATCH /api/cart/items`), and inline **Budget** dropdown bypass the LLM completely while still running the Policy Engine.
2. **Strict Output Token Caps & Low Temperature:**
   - LLM #1 parse & loop steps: `maxTokens: 150`, `temperature: 0`, JSON-only output.
   - LLM #2 narrator: `maxTokens: 60`, `temperature: 0.3–0.4`, max 45 words.
3. **Cards Rendered by Code, Not Tokens:**
   - Restaurant grids, menu rows, cart receipts, `cnf_*` preview tickets, and order steppers are rendered deterministically in React from structured tool JSON. The LLM never burns tokens formatting Markdown tables or prices.
4. **Server-Side Filtering & Compact Payloads:**
   - `search_restaurants` returns top `5` compact rows (`limit` max `10`).
   - `get_menu` returns max `8` rows (filtered by policy first) plus `hidden_by_profile` count.
5. **Bounded History (Flat Prompt Size):**
   - Only the last `6` turns (`history.slice(-6)`) are sent in `buildCompactContext()`. Old tool outputs are summarized to 1 line instead of dumped back into context.
6. **Provider Order & Streaming:**
   - LLM chain: **Groq (`qwen/qwen3.8-27b`, ~170–650 ms)** → **Gemini (`gemini-3.8-flash`)** → **OpenRouter (`meta-llama/llama-3.2-3b-instruct:free`)**.
   - SSE streams `status` and `tool_start` immediately so the UI shows live progress instead of waiting for full turn completion.

---

## 4. Context Management & Grounded Truth (Preventing Hallucinations)

**Exact payload sent to LLM #1 (`buildCompactContext` in `src/genie/orchestrator.ts`):**
- Total size: ~500–800 bytes JSON. **Zero** emails, **zero** passwords, **zero** Bearer tokens, **zero** full catalogue dumps.
- Fields:
  - `profile`: `{ diet, allergens, city, budget }`
  - `state`: `IDLE | SEARCHING | CART | PREVIEW | HIGH_VALUE_ACK | PLACED | TRACKING`
  - `lastRestaurants`: up to 5 `{ id, name }`
  - `lastDishes`: up to 8 `{ id, name, price, veg_type }`
  - `lastRestaurantId`, `lastDishId`, `hasPendingConfirmation`, `lastOrderId`
  - `hints`: allow-listed Hinglish hints from `tagHints()`
  - `recent`: last 6 `{ role, text }` entries

**How we keep answers grounded in truth (and never invent dishes):**
1. **Real dish names in context:** Previously only `lastDishIds` were sent, causing the LLM to guess `"Chicken Biryani"` / `"Mutton Biryani"` from the name `"Biryani Hub 70"` (which actually serves *Healthy* salads & bowls). Adding `lastDishes` with real names/prices/veg types solved this completely.
2. **Restaurant sync on UI button clicks (`active_restaurant_id`):** Clicking **View menu** uses REST (`GET /api/restaurants/:id/menu`), which originally didn't update `session.lastRestaurantId`. Now `POST /api/chat` sends `active_restaurant_id`; if it changed, the backend updates `session.lastRestaurantId` and clears stale `lastDishes` so Genie always checks the menu the user is actually looking at.
3. **Never assume cuisine from a restaurant's name:** Prompts explicitly forbid inventing dishes not in `lastDishes` / `get_menu` (e.g., `"Sweet Point 80"` serves Seafood, `"Biryani Hub 70"` serves Healthy bowls).
4. **No dead-end empty cards:**
   - `emittedRestaurantCardKeys` and `emittedMenuCardKeys` deduplicate identical or empty cards within a single turn.
   - `explainEmptySearch(city, query)` checks whether *any* restaurant in the city is actually open before saying kitchens are closed (avoiding false `"All Hyderabad restaurants are closed"` when only the specific dish is missing).
   - If a `get_menu(query)` returns 0 dishes, Genie fetches the real unfiltered menu once and says: *"I didn't find X at Y, but they have A, B, C. Want one of these, or should I suggest another restaurant?"*
5. **No internal IDs leaked to users:** Narrator prompt forbids `R031`/`D0001`, and `sanitizeDisplayBubble()` strips stray IDs on the frontend; raw IDs and tool arguments live only inside the collapsible dark **MCP Trace** drawer.

---

## 5. Five-Layer Guardrails & Policy Engine (R5)

Every layer runs **in TypeScript/SQL below the tool boundary**:

- **L1 — Search & Menu (`src/policy/engine.ts`):**
  - Diet ladder: `jain ⊂ veg ⊂ eggetarian ⊂ nonveg` (Jain requires `veg_type === 'veg' && jain_friendly === true`).
  - Allergen filtering using `canonicalAllergens()` (e.g., `moongphali` / `groundnut` → `peanut`; `jhinga` / `prawn` → `shellfish`). Unknown/missing allergen metadata counts as **unsafe**.
  - Closed-restaurant exclusion using IST clock (`UTC + 05:30`) with midnight-crossing support (e.g., `18:00-02:00`).
  - REST `GET /api/restaurants/:id/menu` filters the **full** menu by policy *before* applying `limit`, so safe dishes past index 10 are never hidden.
- **L2 — `add_to_cart`:**
  - Hard block returning `ALLERGEN_CONFLICT` or `DIET_CONFLICT` + **2–3 safe alternatives**.
  - Cart-scoped `exclude[]` argument is canonicalised and persisted in `carts.exclusions` (cleared on place, cancel, or clear).
  - Enforces single-restaurant cart (`CART_RESTAURANT_CONFLICT`, supports `replace_cart: true`).
  - Safe coercions only: `"2" → 2`, `"VEG" → "veg"`, Unicode NFKC trim. Limits: qty `1..10` per line, max `25` lines.
- **L3 — `preview_order`:**
  - Re-validates the entire cart against the **current** live user profile (catches profile changed after add), live prices (catches drift), and live open status.
  - Compares **total payable (subtotal + delivery + GST)** against budget and emits `OVER_BUDGET` warning when exceeded.
  - Sets `requires_high_value_ack: true` when `total_payable > 2000`.
  - Issues random 128-bit `cnf_*` confirmation ID stored with `cart_hash`, `user_id`, `state='ISSUED'`, and `expires_at = now + 5 min`.
- **L4 — `place_order`:**
  - Re-runs L3 checks, then executes **one atomic SQL statement**:
    `UPDATE confirmations SET state='USED', order_id=... WHERE id=$1 AND user_id=$2 AND state='ISSUED' AND expires_at > NOW() AND cart_hash=$3`.
  - Structured error codes for every misuse: `CONFIRMATION_REQUIRED`, `CONFIRMATION_NOT_FOUND` (also for foreign user IDs so existence never leaks), `CONFIRMATION_EXPIRED`, `CONFIRMATION_STALE` (cart edited after preview), `CONFIRMATION_ALREADY_USED` (returns existing `order_id`), and `HIGH_VALUE_CONFIRMATION_REQUIRED` (requires `acknowledge_high_value=true` after a **second** explicit yes).
- **L5 — Untrusted Text / Prompt-Injection Sanitisation:**
  - Seed pipeline scans and rewrites prompt-injection text in the 6 affected catalogue descriptions.
  - Runtime sanitiser wraps free text as `{ text, untrusted: true }` and never echoes untrusted catalogue text into error messages.
  - Even if a model obeyed an injected description, L2–L4 still block unsafe adds and unconfirmed orders.

---

## 6. Hinglish Decoding (R1)

`tagHints(text)` in `src/genie/tagger/hinglish.ts`:
- **Rule 1 (Non-destructive):** Never mutates user input. Returns `{ text, hints }`; LLM #1 always sees both.
- **Rule 2 (Allow-list only):**
  - Modifiers: `teekha`/`tikha` → `spicy`, `kam mirchi` → `mild`, `sasta` → `cheap`, `jaldi` → `fast`.
  - Negation-governed exclusions: `bina <noun>`, `<noun> ke bina`, `<noun> nahi chahiye` for `moongphali` (`peanut`), `pyaaz` (`onion`), `lahsun` (`garlic`), `anda` (`egg`). Plain `"anda bhurji"` produces **zero** exclude hints.
  - Whole-message replies: `haan`/`haanji` → `yes`, `nahi` → `no`.
- **Rule 3 (Strict matching):** Unicode letter/digit lookarounds, NFKC normalized, case-folded, longest phrase first.
- **Rule 4 (Deny-list):** `do`, `teen`, `char`, `paanch`, `ek`, `ha`, `ji`, `aur`, `kar` are **never** auto-handled by regex; LLM #1 resolves them in context (and asks 1 clarifying question if `confidence < 0.8`).

---

## 7. MCP Implementation Deep Dive

- **Exact 8 tools:** `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`.
- **Transport:** `@modelcontextprotocol/sdk` Streamable HTTP in **stateless mode** (`POST /mcp`).
- **Authentication:** Every request resolves `Authorization: Bearer <token>` via SHA-256 hash lookup in Postgres `tokens` table (cached briefly in memory). Missing/invalid token returns `HTTP 401` + `WWW-Authenticate: Bearer` without revealing the tool list.
- **Error mapping contract:**
  - Protocol errors use JSON-RPC codes with matching HTTP statuses: `-32700` parse (`400`), `-32600` invalid request (`400`/`413`/`415`), `-32601` unknown method/tool, `-32602` invalid params.
  - Tool errors return MCP `{ isError: true, content: [{ type: "text", text: JSON.stringify({ error: { code, message, hint, retryable, details } }) }] }`.
- **Pre-SDK validation parity:** Both `src/api/app.ts` (HTTP door) and `src/genie/mcp-client.ts` (in-memory door) call `validateToolArgs(TOOL_SCHEMAS[name], args)` before hitting the SDK so malformed args return identical structured `INVALID_ARGUMENT` envelopes on both doors.
- **Why `GET /mcp` returns `405`:** Stateless servers do not keep persistent MCP session streams open.
- **How `exclude` is handled:** External `/mcp` callers get strict Zod validation (`string[]`). Inside Genie's orchestrator only, `normalizeExcludeArg()` coerces LLM hiccups like `exclude: "peanut"` → `["peanut"]` before calling the strict tool.

---

## 8. Caching, Instant Responses & Concurrency

- **In-memory `CatalogueIndex`:** Loaded once at boot (~20–40 MB). Zero DB round-trips for restaurant search, menu filtering, or ETA computation (`haversineKm` → `Math.max(5, Math.round(km * 3))` + `prep_minutes`).
- **Open-Meteo Weather Cache (Bonus 2):** Per-city weather cached for **30 minutes** (0 ms on hit). Falls back cleanly to IST meal-slot suggestions if weather fails.
- **LLM Gateway (`src/genie/llm.ts`):**
  - `Semaphore(6)` in-flight limit with FIFO queue.
  - `8000 ms` per-provider timeout (`LLM_TIMEOUT_MS`).
  - Provider chain: `groq` → `gemini` → `openrouter`, structured `[llm]` fallback logs.
  - Total failure → hint-only fallback returning top 3 safe restaurants (never a 500 or blank screen).
- **Database & Auth Concurrency:**
  - `postgres.js` pool max `8`.
  - `scrypt` max `2` concurrent hashes, queue cap `20`, then `429 AUTH_BUSY`.
  - `Idempotency-Key` supported on `POST /api/orders` (`UNIQUE (user_id, idempotency_key)`).
  - Cancel runs inside a transaction with `SELECT ... FOR UPDATE`.
- **Streaming & Proxy Hygiene:**
  - SSE cap `30` concurrent order streams, `15 s` heartbeat comment, snapshot on connect.
  - Caddy `flush_interval -1` disables buffering so SSE chat and order events arrive immediately.
- **Abuse limits:** `60 req/min` per token, per-IP limit on `/api/eval/token`, `100 kb` JSON body limit, `25 s` request timeout, 24 h purge for eval users.

---

## 9. Stateless Order Simulator (R4)

`computeState(order, now)`:
- `elapsedMin = ((now - placed_at) / 60_000) * order.sim_speed`
- If `order.cancelled_at && order.cancelled_at <= now` → **`CANCELLED`**
- `elapsedMin < 1` → **`PLACED`** *(cancel allowed)*
- `elapsedMin < 2` → **`ACCEPTED`** *(cancel allowed)*
- `elapsedMin < 2 + prep_min` → **`PREPARING`**
- `elapsedMin < 2 + prep_min + travel_min` → **`OUT_FOR_DELIVERY`**
- Otherwise → **`DELIVERED`**
- Because `sim_speed` is saved on each order row at placement time, changing config later never alters in-flight orders.

---

## 10. Honest Metrics & Real Bugs Caught and Fixed

**Verified numbers**
- `npm run eval` (`data/raw/twiggy_genie_v1/intents.json`, deterministic mode): **`40/40`** task success, **`10/10`** hold-out, **`0`** constraint violations, **`15/15`** dual-door traps, `85%` planner (`34`) / `15%` loop (`6`), `p50 2 ms / p95 8 ms`.
- `npm run loadtest`: 10 virtual users × 5 full order flows (`50` orders) + `6` concurrent signups → **`0` errors, `0` duplicates, `265 MB` peak RSS**, `OOMKilled: false`.
- Live HTTPS probe (`https://13.233.116.130.nip.io`): **`27/27` passed**, `~90 MB` RSS idle.
- Conformance suite: `200` fuzz payloads, `0` HTTP 500s.

**Key bugs caught & fixed (great walkthrough stories)**
1. **Trap `T6–T8` (`12/15` → `15/15`):** `createInMemoryMcpClient()` bypassed `app.ts`'s pre-SDK Zod check, returning plain SDK text on bad `quantity` args. Added `validateToolArgs()` inside `src/genie/mcp-client.ts`.
2. **Hallucinated dish names:** LLM only saw `lastDishIds`, so it invented `"Mutton Biryani"` from `"Biryani Hub 70"` (a Healthy bowl kitchen). Added `lastDishes` with real names/prices/veg types.
3. **Stale restaurant context after `View menu`:** REST menu clicks didn't update `session.lastRestaurantId`. Added `active_restaurant_id` on `POST /api/chat`.
4. **Menu `limit` before policy filter:** `GET /api/restaurants/:id/menu` sliced 10 dishes before filtering, returning `0` safe dishes at `Sweet Point 80`. Flipped to filter full menu first, then apply `limit`.
5. **Multi-word search query bug:** Exact substring match failed on `"sweet dessert"` and `"protein filling"`. Tokenized with `expandQueryTokens()` + `QUERY_SYNONYMS` in `CatalogueIndex`.
6. **Loop duplicate cards & `exclude: "peanut"` string:** Added `normalizeExcludeArg()`, per-turn card deduplication, and `explainEmptySearch()` (checks if city actually has open kitchens before claiming it's closed).
7. **`Preview order` button called `view_cart`:** Added deterministic `preview_order` fast path (`0` LLM calls).

---

## 11. Likely Round 2 Walkthrough Questions & Crisp Answers

1. **Why does the confirmation ID live in Postgres instead of the prompt?**
   Prompts can be ignored or injected. A Postgres row bound to `user_id`, `cart_hash`, `state='ISSUED'`, and `expires_at` (5 min) consumed by one atomic `UPDATE` guarantees no model bug or injection can place an unconfirmed or duplicate order.
2. **What happens if someone calls `/mcp` directly to bypass Genie?**
   Nothing is bypassed. All 5 guardrail layers (L1–L5) live in `src/policy/` and `src/domain/`, below `src/mcp/`. ESLint forbids `domain/` and `policy/` from importing `genie/`, verified in CI by `tests/lint-ban.test.ts` and the conformance suite.
3. **How do you handle Hinglish without breaking English?**
   Non-destructive `tagHints()` emits allow-listed hints alongside untouched text. Negations (`bina moongphali`) require a negation cue so `"anda bhurji"` stays a dish. Ambiguous numerals (`do`, `char`, `teen`) are deny-listed and resolved by LLM #1 in context.
4. **How do you decide when to ask vs. act?**
   Reversible + clear (`search`, `add`) → act and state assumptions. Ambiguous / `confidence < 0.8` → ask **1** clarifying question with 2–3 tappable options. Irreversible (`place_order`) → always show preview and require explicit yes (`2` yeses above ₹2,000).
5. **Why not use a single ReAct agent for everything?**
   Simple turns (85% of traffic) don't need multi-step reasoning. Binary handoff routes simple high-confidence single-action turns to a thin deterministic planner (faster, cheaper, predictable) and reserves the 4-step bounded loop for complex/ambiguous turns.
6. **What happens if all LLM providers are down or rate-limited?**
   `Semaphore(6)` prevents 429 cascades; calls fall back `groq → gemini → openrouter` (`8 s` timeout each). If all fail, Genie drops to hint-only fallback and returns the top 3 safe restaurants matching the user's profile and Hinglish hints.
7. **How do you prevent OOM on a small EC2 instance during a signup burst?**
   Node built-in `crypto.scrypt` at 16 MiB/hash, capped at **2 concurrent** hashes (~32 MiB peak), queue cap **20**, returning `429 AUTH_BUSY` beyond that. Session tokens use random 256-bit values hashed with SHA-256 (never `scrypt`).
8. **What happens to an in-flight order if the container restarts?**
   Nothing freezes. `computeState(order, now)` is pure math over Postgres timestamps and per-order `sim_speed`. When clients reconnect to `/api/orders/:id/stream`, the server sends the current computed snapshot immediately.
9. **How do you prevent double-click orders or cancel races?**
   Double-clicks hit the atomic `UPDATE confirmations WHERE state='ISSUED'` (second click gets `CONFIRMATION_ALREADY_USED` with the existing `order_id`), and REST supports `Idempotency-Key`. Cancels use `SELECT ... FOR UPDATE` inside a transaction (one winner, second returns idempotent `CANCELLED`).
10. **What if a user edits their cart after previewing?**
    The cart hash changes. `place_order` compares the stored `cart_hash` against the live cart and rejects with `CONFIRMATION_STALE`.
11. **What if a user changes their diet/allergens after adding a dish?**
    `preview_order` and `place_order` both re-run L3 policy checks against the **live** user profile, blocking the unsafe item before any order is created.
12. **How do you protect against prompt injection inside restaurant descriptions?**
   Two lines of defence: seed-time rewrite of the 6 injected descriptions + runtime sanitiser wrapping free text as `{ text, untrusted: true }`, plus L2–L4 code gates that block unsafe adds and unconfirmed orders even if the LLM were fooled.
13. **Why keep `GET /api/restaurants/:id/menu` and MCP `get_menu`?**
   So UI **View menu** clicks are instant (~180 ms over HTTPS, 0 LLM cost) while still calling the exact same `filterMenuByPolicy()`. Passing `active_restaurant_id` on `POST /api/chat` keeps Genie's conversation context in sync.
14. **Why isn't `api` querying Postgres for restaurant searches?**
   120 restaurants and 3,000 dishes fit comfortably in ~20–40 MB RAM. Indexing them in `CatalogueIndex` drops search latency to ~1–5 ms and frees Neon DB connections for transactional cart/order/auth writes.
15. **Why stateless Streamable HTTP for MCP?**
   No sticky sessions, horizontal scaling works out of the box, restarts drop zero MCP state, and every `POST /mcp` authenticates cleanly via `Authorization: Bearer`.
16. **How do you keep token costs low and predictable?**
   Zero-LLM fast paths, `maxTokens: 150` parse / `60` narrate, code-rendered UI cards, compact `buildCompactContext()` (~500–800 bytes), bounded 6-turn history, server-side filtering (`limit <= 8`).
17. **What are your honest eval limitations?**
   The `40/40` eval runs in **deterministic stub-LLM mode** so it's reproducible in CI without hitting free-tier quotas. Live LLM quality was tested interactively (and caught real edge cases like hallucinated dish names, `exclude` string coercion, and filter carryover — all fixed).
18. **How is the production stack secured?**
   All secrets live only in `/home/ssm-user/twiggy/.env.runtime` (`chmod 600`) on EC2; zero secrets in GitHub or Vercel. SSH port 22 is closed (SSM Session Manager only). Caddy serves HTTPS on ports 80/443; `ORIGIN_SECRET` is wired for CloudFront cutover once AWS verification completes.
19. **How do you monitor costs and avoid surprise bills?**
   EC2 `t3.small` (~$15–20/mo) + public IPv4 (~$3.60/mo) + Neon free tier. Set AWS Budgets viewing **credits excluded**; Free plan credits expire at 6 months or exhaustion.
20. **What was the single most valuable bug you found during testing?**
   `T6–T8` — Genie's in-memory MCP client bypassed `app.ts`'s pre-SDK Zod validation, causing `12/15` traps instead of `15/15`. Moving `validateToolArgs()` directly into `createInMemoryMcpClient()` unified both doors permanently.
