# Twiggy Genie

Commerce API + stateless MCP server + Genie ordering agent for food delivery (120 restaurants, 3,000 dishes across 6 Indian cities). Correctness first, low latency second, sized for ~10 concurrent users in a single stateless Docker container on AWS.

## Quick Start

```bash
npm install
cp .env.example .env          # set MCP_DEV_TOKEN for local Phase 0 testing
npm run check                 # lint + typecheck + vitest
npm run build && npm start    # serves /healthz and POST /mcp on :8080
```

```bash
# Verify health and Bearer-guarded /mcp
curl -s http://localhost:8080/healthz
curl -si -X POST http://localhost:8080/mcp -H 'content-type: application/json' -d '{}'
```

## Architecture

```text
+-------------------------------+      +------------------------------------------+
| Genie Web App (React SPA)     |      | Any MCP Client                           |
| chat SSE · tool trace · cart  |      | Claude · Cursor · Inspector · Eval tests |
+---------------+---------------+      +--------------------+---------------------+
                | /api/chat (SSE) + REST                    | POST /mcp (Bearer)
                v                                           v
+---------------------------------------------------------------------------------+
| ONE Stateless Docker Container (EC2 t3.small · Node 22 · Express 5)             |
|                                                                                 |
|  +-----------------------+  +------------------------+  +--------------------+  |
|  | Genie Orchestrator    |  | MCP Server (POST /mcp) |  | Commerce REST API  |  |
|  | 1 Router (0 LLM)      |  | Stateless Streamable   |  | /api/auth, /cart,  |  |
|  | 2 Hint tagger (R1)    |  | Bearer -> user_id      |  | /orders, /eval/tok |  |
|  | 3 LLM #1 parse        |  | 8 typed Zod tools      |  | /healthz           |  |
|  | 4 Binary handoff (R2) |  | JSON-RPC error mapper  |  | Lazy state (R4)    |  |
|  +-----------+-----------+  +-----------+------------+  +---------+----------+  |
|              | in-memory MCP            |                         |             |
|              +------------------------->+<------------------------+             |
|                                         v                                       |
|  +---------------------------------------------------------------------------+  |
|  | Domain Service + POLICY ENGINE (R5: all guardrails below tool boundary)   |  |
|  | diet · allergen synonyms · exclude[] · budget · ₹2k ack · sanitiser · cnf |  |
|  +-----------------------+-----------------------------+---------------------+  |
|                          |                             |                        |
|            +-------------+------------+     +----------+-----------+            |
|            | In-memory Catalogue      |     | Amazon RDS Postgres  |            |
|            | 120 restaurants · 3k dish|     | users·tokens·carts   |            |
|            +--------------------------+     +----------------------+            |
+---------------------------------------------------------------------------------+
```

See [ARCHITECTURE.md](./ARCHITECTURE.md) for Mermaid diagrams, state machine, and concurrency details, and [docs/DATA_PROFILE.md](./docs/DATA_PROFILE.md) for dataset findings.

## `/api/eval/token` Guide

Test harnesses mint a passwordless synthetic user and 256-bit Bearer token (stored as SHA-256; purged after 24 h):

```bash
# 1. Mint token (diets: veg | eggetarian | nonveg | jain; aliases non-veg/non_veg accepted)
TOKEN=$(curl -s -X POST http://localhost:8080/api/eval/token \
  -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":350}' \
  | jq -r '.token')

# 2. Call /mcp directly (or paste Bearer token into MCP Inspector -> Streamable HTTP)
curl -s -X POST http://localhost:8080/mcp \
  -H "authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
```

## MCP Tools (8-Tool Surface)

| Tool | Purpose | Key Guardrails |
|---|---|---|
| `search_restaurants` | Filter by city, cuisine, price, ETA, `exclude[]` | L1 diet/allergen filter, closed excluded (IST) |
| `get_menu` | Filtered compact menu (limit ≤ 8) | L1 unsafe dishes hidden & counted, L5 sanitised |
| `add_to_cart` | Add/update dish with `exclude[]`, `replace_cart` | L2 hard block (`ALLERGEN_CONFLICT`, `DIET_CONFLICT`) |
| `view_cart` | Current single-restaurant cart + exclusions | Per-user isolation (`user_id`) |
| `preview_order` | Re-validate cart, compute fees/total, issue `cnf_*` | L3 drift/budget warning, ₹2,000 flag |
| `place_order` | Atomically consume `cnf_*` and create order | L4 single-use, 5-min TTL, ₹2,000 2nd ack |
| `track_order` | Pure-function state from timestamps (`computeState`) | User-scoped (`ORDER_NOT_FOUND` on foreign id) |
| `cancel_order` | Row-locked cancel in `PLACED`/`ACCEPTED` only | Idempotent on repeat; `CANNOT_CANCEL` later |

All 8 tools are live on `POST /mcp` (stateless Streamable HTTP with per-user Bearer auth and Policy Engine enforcement).

## Guardrails (5 Layers)

- **L1 Search/Menu:** Unsafe dishes filtered out and reported as `hidden_by_profile`; closed restaurants excluded (IST clock + `is_open`).
- **L2 Add to Cart:** Hard block with structured error code + 2–3 safe alternatives; missing allergen metadata treated as unsafe.
- **L3 Preview Order:** Re-validates full cart against live profile, prices, and open status; warns on `OVER_BUDGET` (vs total payable incl. fees); flags `> ₹2,000`.
- **L4 Place Order:** Atomic SQL `UPDATE ... WHERE state='ISSUED' AND not expired AND same user AND cart_hash`; requires `acknowledge_high_value=true` above ₹2,000.
- **L5 Untrusted Text:** 6 prompt-injected descriptions rewritten at seed time + runtime sanitiser returning `{ text, untrusted: true }`.

## Error Contract

Every error returns a uniform envelope—never a stack trace and never HTTP 500 on bad input:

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

Protocol failures use JSON-RPC codes (`-32700` parse, `-32600` invalid request / 413 / 415, `-32601` unknown method, `-32602` invalid params); tool failures return MCP `isError: true` so calling models can recover.

## Five Pre-Code Risk Fixes (R1–R5)

| Risk | Enforcement | Proof |
|---|---|---|
| **R1** Hinglish regex corrupting English (`do`/`char`) | Allow-list hints only, untouched text (`src/genie/tagger/hinglish.ts`) | `tests/hinglish.test.ts` (230 dish names + English corpus) |
| **R2** Two overlapping orchestrators | Binary handoff: simple & conf ≥ 0.8 & 1 action → planner, else bounded loop | `tests/handoff.test.ts` (20-case routing table) |
| **R3** `argon2id` OOM on signup bursts | Node `crypto.scrypt` (16 MiB, max 2 concurrent, queue 20, `429 AUTH_BUSY`) | Concurrent signup test (Phase 1 & 4) |
| **R4** In-memory timers freezing orders | Pure `computeState(order, now)` from Postgres timestamps, no writers | Boundary + restart tests (Phase 1) |
| **R5** Hidden tests bypassing Genie | Policy Engine below tool boundary; ESLint bans `genie/` in `domain/` & `policy/` | `tests/lint-ban.test.ts` + conformance suite (Phase 2) |

## Evaluation Results

Measured locally against Neon PostgreSQL (`npm run eval` deterministic seeded mode; `npm run loadtest` real concurrent HTTP + MCP + scrypt):

| Metric | Target | Baseline (Phase 4) | Final (Phase 4) |
|---|---|---:|---:|
| Task success (40 intents / hold-out 10) | Set from baseline | `40/40` (`10/10`) | `40/40` (`10/10`) |
| Constraint violations (Genie + `/mcp`) | `0` | `3` *(T6–T8)* | **`0`** |
| 15-task dual-door trap pack | `15/15` | `12/15` | **`15/15`** |
| Route mix (planner share) | `≥ 70%` | `85.0%` (`34/6`) | `85.0%` (`34/6`) |
| Eval latency (deterministic, no LLM RTT) | — | `1 ms / 5 ms` | `1 ms / 5 ms` |
| 10-user load + 6 signups (50 orders) | `0 err, 0 dup, <1 GB` | — | **`0 err, 0 dup, 265 MB RSS`** (`p50 2.5s / p95 2.8s`) |

**Phase 4 failure caught & fixed (`T6–T8`):** Genie's in-memory MCP client ([mcp-client.ts](./src/genie/mcp-client.ts)) bypassed `src/api/app.ts`'s pre-SDK Zod check, so bad `quantity` args (`"two"`, `9999`, `0`) returned plain SDK text instead of structured `INVALID_ARGUMENT` envelopes (`12/15` traps). Added `TOOL_SCHEMAS` + `validateToolArgs()` directly in `createInMemoryMcpClient().callTool()` so both doors match identically (`15/15`, `0` violations).

## Git Workflow

- **Branches:** `feature_<Number>_<Name_of_feature>` (e.g., `feature_0_foundations`).
- **Commits:** Meaningful micro-commits prefixed with `(feature)`, `(fix)`, `(docs)`, `(test)`, `(chore)`, or `(refactor)`. Every commit passes `npm run check`.

## Deployment Notes (AWS EC2 + Vercel)

- **Backend (AWS EC2 `t3.small`, `ap-south-1`):** `compose.yaml` runs `api` (`SERVICE_MODE=api`), `mcp` (`SERVICE_MODE=mcp`), and `caddy:2-alpine` terminating HTTPS on `13.233.116.130.nip.io` with `flush_interval -1` for SSE (CloudFront on hold; `SERVICE_MODE=all` also works as a single container). Reads `/home/ssm-user/twiggy/.env.runtime` (Neon PostgreSQL + secrets).
- **Frontend (Vercel):** Deploy `web/` with Root Directory `web`, Framework `Vite`, and `VITE_API_BASE=https://13.233.116.130.nip.io` (CORS defaults allow `http://localhost:5173,https://*.vercel.app`).
- **LLM Gateway:** `groq` (`qwen/qwen3.8-27b`) → `gemini` (`gemini-3.8-flash`) → `openrouter` (`meta-llama/llama-3.2-3b-instruct:free`), semaphore `6`, `8 s` timeout, structured `[llm]` logs, hint-only fallback.
- **Local Docker:** `docker compose -f compose.local.yaml up -d --build` runs 3 separate containers (`api:8080`, `mcp:8081`, `web:5173`).
- **Cost & Budget:** EC2 `t3.small` (~$15–20/mo) + public IPv4 (~$3.60/mo), Neon free tier. Configure AWS Budgets viewing **credits excluded**; Free plan credits expire at 6 months or exhaustion.

## Phase Status

| Phase | Scope | Status |
|---|---|---|
| **0** | Foundations, dataset profile, R1/R2/R5 stubs, stateless `/mcp`, CI, Docker | Done |
| **1** | Seed + injection rewrite, scrypt auth, Commerce REST API, lazy simulator | Done (Neon verified) |
| **2** | Policy Engine, 8 MCP tools, confirmation gate, conformance suite | Done (`35` neg, `200` fuzz, `0` 500s) |
| **3** | Genie orchestrator (Groq → Gemini → OpenRouter) + React SPA (`web/`) | Done (Vercel-ready + EC2 Caddy) |
| **4** | Eval harness (40 intents + 15 traps), 10-user load + signup burst | Done (`0` violations, `265 MB` RSS) |
| **5** | Bonus 1 (8 Hinglish intents), Bonus 2 (IST + Open-Meteo), final docs | Done locally · Ready for single EC2 deploy |
