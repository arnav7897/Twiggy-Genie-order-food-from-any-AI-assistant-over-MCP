# Twiggy Genie

Commerce API + stateless MCP server + Genie ordering agent for food delivery (120 restaurants, 3,000 dishes across 6 Indian cities). Correctness first, low latency second, deployed live with **Vercel** (`web/`), **AWS EC2 `t3.small`** (`caddy`, `api`, `mcp`), and **Neon PostgreSQL**.

## Live Deployment

- **Web App (Vercel):** https://twiggy-genie-order-food-from-any-ai-three.vercel.app/
- **REST API (EC2 + Caddy TLS):** https://13.233.116.130.nip.io
- **MCP Endpoint (Streamable HTTP):** https://13.233.116.130.nip.io/mcp
- **Health Check:** https://13.233.116.130.nip.io/healthz

## Quick Start (Local)

```bash
# Option A: Node dev server
npm install
cp .env.example .env          # set DATABASE_URL, TOKEN_PEPPER, GROQ_API_KEY, GEMINI_API_KEY
npm run check                 # lint + typecheck + vitest
npm run build && npm start    # serves /healthz, /api/*, and POST /mcp on :8080

# Option B: 3 local Docker containers (api:8080, mcp:8081, web:5173)
docker compose -f compose.local.yaml up -d --build
```

## Architecture

```text
+-----------------------------------+      +------------------------------------------+
| Genie Web App (Vercel · web/)     |      | Any MCP Client                           |
| chat SSE · tool trace · cart ·    |      | Claude · Cursor · Inspector · Eval tests |
| /orders live tracking · 4-step    |      | (calls /mcp directly, bypasses Genie)    |
+-----------------+-----------------+      +--------------------+---------------------+
                  | /api/* (REST + SSE)                         | POST /mcp (Bearer)
                  v                                             v
+-------------------------------------------------------------------------------------+
| AWS EC2 t3.small (ap-south-1) · Docker Compose                                      |
|                                                                                     |
|  +--------------------------- Caddy 2 (TLS · Auto HTTPS) ------------------------+  |
|  |  13.233.116.130.nip.io  ·  flush_interval -1 (SSE)  ·  /mcp* -> mcp:8080      |  |
|  +----------------------+----------------------------------+---------------------+  |
|                         v                                  v                        |
|  +--------------------------------------+  +-------------------------------------+  |
|  | api container (SERVICE_MODE=api)     |  | mcp container (SERVICE_MODE=mcp)    |  |
|  | Genie Orchestrator + REST API        |  | Stateless Streamable HTTP /mcp      |  |
|  | 1 Router + fast paths (0 LLM)        |  | Bearer -> user_id                   |  |
|  | 2 Hint tagger (R1, text untouched)   |  | 8 typed Zod tools                   |  |
|  | 3 LLM #1 parse -> binary handoff (R2)|  | JSON-RPC + isError envelope         |  |
|  +------------------+-------------------+  +------------------+------------------+  |
|                     | in-memory MCP                           |                     |
|                     +------------------------->+<-------------+                     |
|                                                v                                    |
|  +-------------------------------------------------------------------------------+  |
|  | Domain Service + POLICY ENGINE (R5: all guardrails below tool boundary)       |  |
|  | diet · allergen synonyms · exclude[] · budget · ₹2k ack · sanitiser · cnf_*   |  |
|  +-----------------------+-----------------------------------+-------------------+  |
|                          |                                   |                      |
|            +-------------+------------+           +----------+-----------+          |
|            | In-memory Catalogue      |           | Neon PostgreSQL      |          |
|            | 120 restaurants · 3k dish|           | users·tokens·carts   |          |
|            +--------------------------+           | confirmations·orders |          |
|                                                   +----------------------+          |
+-------------------------------------------------------------------------------------+
```

See [ARCHITECTURE.md](./ARCHITECTURE.md) for Mermaid diagrams (high-level, user flow, Genie handoff, UML state machine, full sequence diagram, order simulator, confirmation gate, and ER schema) and [docs/DATA_PROFILE.md](./docs/DATA_PROFILE.md) for dataset findings.

## `/api/eval/token` Guide

Test harnesses mint a passwordless synthetic user and 256-bit Bearer token (stored as SHA-256; purged after 24 h):

```bash
# 1. Mint token (diets: veg | eggetarian | nonveg | jain; aliases non-veg/non_veg accepted)
TOKEN=$(curl -s -X POST https://13.233.116.130.nip.io/api/eval/token \
  -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":350}' \
  | jq -r '.token')

# 2. Call /mcp directly (or paste Bearer token into MCP Inspector -> Streamable HTTP)
curl -s -X POST https://13.233.116.130.nip.io/mcp \
  -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
```

## MCP Tools (8-Tool Surface)

| Tool | Purpose | Key Guardrails |
|---|---|---|
| `search_restaurants` | Filter by city, cuisine, price, ETA, `exclude[]` | L1 diet/allergen filter, closed excluded (IST), tokenized craving search |
| `get_menu` | Filtered compact menu (limit ≤ 8) | L1 unsafe dishes hidden & counted, L5 sanitised |
| `add_to_cart` | Add/update dish with `exclude[]`, `replace_cart` | L2 hard block (`ALLERGEN_CONFLICT`, `DIET_CONFLICT` + safe alternatives) |
| `view_cart` | Current single-restaurant cart + exclusions | Per-user isolation (`user_id`) |
| `preview_order` | Re-validate cart, compute fees/total, issue `cnf_*` | L3 drift/budget warning, `> ₹2,000` flag |
| `place_order` | Atomically consume `cnf_*` and create order | L4 single-use, 5-min TTL, `> ₹2,000` 2nd ack |
| `track_order` | Pure-function state from timestamps (`computeState`) | User-scoped (`ORDER_NOT_FOUND` on foreign id) |
| `cancel_order` | Row-locked cancel in `PLACED`/`ACCEPTED` only | Idempotent on repeat; `CANNOT_CANCEL` later |

## Guardrails (5 Layers)

- **L1 Search/Menu:** Unsafe dishes filtered out and reported as `hidden_by_profile`; closed restaurants excluded (IST clock + `is_open`). REST `GET /api/restaurants/:id/menu` filters the full menu before applying `limit` so safe dishes past index 10 are never hidden.
- **L2 Add to Cart:** Hard block with structured error code + 2–3 safe alternatives; missing allergen metadata treated as unsafe.
- **L3 Preview Order:** Re-validates full cart against live profile, prices, and open status; warns on `OVER_BUDGET` (vs total payable incl. fees); flags `> ₹2,000`.
- **L4 Place Order:** Atomic SQL `UPDATE ... WHERE state='ISSUED' AND not expired AND same user AND cart_hash`; requires `acknowledge_high_value=true` above ₹2,000.
- **L5 Untrusted Text:** 6 prompt-injected descriptions rewritten at seed time + runtime sanitiser returning `{ text, untrusted: true }`.

## Error Contract

Every error returns a uniform envelope (never a stack trace, never HTTP 500 on bad input):

```json
{
  "error": {
    "code": "ALLERGEN_CONFLICT",
    "message": "Dish contains peanut",
    "hint": "Choose one of the safe alternatives.",
    "retryable": false,
    "details": { "allergen": "peanut", "alternatives": ["D0002", "D0005"] }
  }
}
```

Protocol failures use JSON-RPC codes (`-32700` parse, `-32600` invalid request / `413` / `415`, `-32601` unknown method, `-32602` invalid params); tool failures return MCP `isError: true` so calling models can recover.

## Five Pre-Code Risk Fixes (R1–R5)

| Risk | Enforcement | Proof |
|---|---|---|
| **R1** Hinglish regex corrupting English (`do`/`char`) | Allow-list hints only, untouched text (`src/genie/tagger/hinglish.ts`) | `tests/hinglish.test.ts` (230 dish names + English corpus) |
| **R2** Two overlapping orchestrators | Binary handoff: simple & conf ≥ 0.8 & 1 action → planner, else bounded loop | `tests/handoff.test.ts` (20-case routing table) |
| **R3** `argon2id` OOM on signup bursts | Node `crypto.scrypt` (16 MiB, max 2 concurrent, queue 20, `429 AUTH_BUSY`) | Concurrent signup test (Phase 1 & 4) |
| **R4** In-memory timers freezing orders | Pure `computeState(order, now)` from Postgres timestamps, no writers | Boundary + restart tests (Phase 1) |
| **R5** Hidden tests bypassing Genie | Policy Engine below tool boundary; ESLint bans `genie/` in `domain/` & `policy/` | `tests/lint-ban.test.ts` + conformance suite (Phase 2) |

## Evaluation Results

Measured via `npm run eval` against `data/raw/twiggy_genie_v1/intents.json` (deterministic mode), `npm run loadtest` (10 VUs + 6 concurrent signups), and live HTTPS probes:

| Metric | Target | Result |
|---|---|---|
| Task success (40 intents / hold-out 10) | Set from baseline | **`40/40`** (`10/10` hold-out) |
| Constraint violations (Genie + `/mcp`) | `0` | **`0`** |
| 15-task dual-door trap pack | `15/15` | **`15/15`** |
| Route mix (planner share) | `≥ 70%` | **`85%`** (`34` planner / `6` loop) |
| Route success | — | `34/34` planner · `6/6` loop |
| Deterministic eval latency (`p50` / `p95`) | — | **`2 ms` / `8 ms`** |
| Live HTTPS probe (EC2 + Caddy + Neon) | All green | **`27/27` passed** (`~90 MB` RSS) |
| 10-user load + 6 signups (50 orders) | `0 err, 0 dup, <1 GB` | **`0 err, 0 dup, 265 MB RSS`** |

**Failure caught & fixed (`T6–T8`):** Genie's in-memory MCP client ([mcp-client.ts](./src/genie/mcp-client.ts)) originally bypassed `src/api/app.ts`'s pre-SDK Zod check, returning plain SDK text on bad `quantity` args (`12/15` traps). Added `TOOL_SCHEMAS` + `validateToolArgs()` directly in `createInMemoryMcpClient().callTool()` so both doors match identically (`15/15`, `0` violations).

## Frontend Pages (`web/`)

- `/` — Landing page with interactive order preview ticket, preset prompts, Guest Sandbox, Sign in, and MCP Setup.
- `/login` & `/signup` — Auth modal with `crypto.scrypt` accounts + 24h Guest Sandbox entry.
- `/genie` (`/chat`) — Streaming chat, tool status accordion, restaurant/menu cards with FSSAI marks, `Add` / `− 1 +` steppers, inline budget selector, docked Live Cart, and `preview_order` confirmation gate.
- `/orders` & `/orders/:id` — Past orders and live SSE order lifecycle with `Cancel order` enabled in `PLACED`/`ACCEPTED`.
- `/profile` — Diet, city (6 Indian cities), Hinglish allergen toggles, and budget cap.
- `/mcp-setup` — Collapsed-by-default dark **MCP Trace & Setup** drawer with live tool call log + copyable Cursor, MCP Inspector, and Claude Desktop configs.
- `? Tour` — Skippable 4-step interactive walkthrough persisted in `localStorage`.

## Deployment Notes (AWS EC2 + Vercel)

- **Backend (AWS EC2 `t3.small`, `ap-south-1`):** `compose.yaml` runs `api` (`SERVICE_MODE=api`), `mcp` (`SERVICE_MODE=mcp`), and `caddy:2-alpine` terminating HTTPS on `13.233.116.130.nip.io` with `flush_interval -1` for SSE. Reads `/home/ssm-user/twiggy/.env.runtime` (`DATABASE_URL` Neon, `TOKEN_PEPPER`, `GROQ_API_KEY`, `GEMINI_API_KEY`, `MCP_DEV_TOKEN`, `CORS_ORIGINS`).
- **Frontend (Vercel):** Root Directory `web`, Framework `Vite`, single public env var `VITE_API_BASE=https://13.233.116.130.nip.io` (zero secrets in Vercel).
- **LLM Gateway:** `groq` (`qwen/qwen3.8-27b`) → `gemini` (`gemini-3.8-flash`) → `openrouter` (`meta-llama/llama-3.2-3b-instruct:free`), semaphore `6`, `8 s` timeout, structured `[llm]` logs, hint-only fallback.
- **Git Workflow:** Feature branches `feature_<Number>_<Name>`, micro-commits prefixed with `(feature)`, `(fix)`, `(docs)`, `(test)`, `(chore)`, or `(refactor)`.

## Phase Status

| Phase | Scope | Status |
|---|---|---|
| **0** | Foundations, dataset profile, R1/R2/R5 stubs, stateless `/mcp`, CI, Docker | Done |
| **1** | Seed + injection rewrite, scrypt auth, Commerce REST API, lazy simulator | Done |
| **2** | Policy Engine, 8 MCP tools, confirmation gate, conformance suite | Done (`200` fuzz, `0` 500s) |
| **3** | Genie orchestrator (Groq → Gemini → OpenRouter) + React SPA (`web/`) | Live (Vercel + EC2) |
| **4** | Eval harness (40 intents + 15 traps), 10-user load + signup burst | Done (`40/40`, `0` violations) |
| **5** | Bonus 1 (Hinglish), Bonus 2 (IST + Open-Meteo), unslop UI, live deploy | **Live** |
