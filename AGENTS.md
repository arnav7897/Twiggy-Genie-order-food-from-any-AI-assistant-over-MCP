# Twiggy Genie — Agent Guide

## Stack & Commands
- **Runtime:** Node 22+, TypeScript (strict, `NodeNext`, `.js` import extensions), Express 5, `@modelcontextprotocol/sdk` (stateless Streamable HTTP), Zod, Vitest, ESLint 9 flat config.
- **Checks:** `npm run check` (`lint` + `typecheck` + `test`), `npm run build`, `npm run profile:data`.
- **Definition of done:** `npm run check` passes with zero warnings/errors and diff is minimal.

## Layer & Dependency Rules
- `src/shared/` — error catalogue, Zod schemas, pure types.
- `src/policy/` — all guardrails (diet, allergens, exclusions, budget, ₹2,000 ack, sanitiser).
- `src/domain/` — catalogue index, auth, cart, order state machine, confirmation gate.
- `src/mcp/` — stateless MCP server exposing **exactly** the 8 specified tools.
- `src/api/` — Express REST + `/mcp` + `/healthz`.
- `src/genie/` — client-only orchestrator (router, Hinglish tagger, handoff, planner, loop).
- **Hard ban (R5):** `src/domain/` and `src/policy/` MUST NEVER import from `src/genie/` (enforced by ESLint `no-restricted-imports` and `tests/lint-ban.test.ts`). Deleting `src/genie/` must leave every guardrail test passing.

## Non-Negotiable Risk Rules (R1–R5)
- **R1 (Hinglish):** Never rewrite user text. `tagHints()` emits allow-listed hints beside untouched text. Numerals (`do`, `char`, `teen`, `paanch`, `ek`) and particles (`ha`, `ji`, `aur`, `kar`) are deny-listed and resolved by LLM #1 in context.
- **R2 (Handoff):** Single binary rule after LLM #1: `planner` iff valid JSON AND simple intent (`search|add_item|set_quantity|remove_item|track`) AND `confidence >= 0.8` AND `actions.length === 1`; else `bounded loop` (max 4 steps). `place_order` is never in planner or loop.
- **R3 (Auth memory):** Use Node built-in `crypto.scrypt` (16 MiB/hash, max 2 concurrent, queue 20, then `429 AUTH_BUSY`). Bearer tokens use random 256-bit values hashed with SHA-256.
- **R4 (Order state):** Pure function `computeState(order, now)` from Postgres timestamps + per-order `sim_speed` + `cancelled_at`. Zero `setInterval` writers or in-memory timers.
- **R5 (Policy owns guards):** Allergen synonyms, `exclude[]`, injection sanitising, diet, budget, ₹2,000, closed-restaurant, and confirmation gate live below the tool boundary so raw `/mcp` callers get identical protection.

## Error Contract
- Every failure returns `{"error":{"code","message","hint","retryable","details"}}`.
- Never return a stack trace, silent success, or HTTP 500 on bad input.
- Protocol failures use JSON-RPC codes (`-32700` parse, `-32600` invalid request, `-32601` not found, `-32602` invalid params) with matching HTTP status (`400/413/415/401/405`).
- Tool failures return MCP `{ isError: true, content: [{ type: "text", text: JSON.stringify(envelope) }] }`.

## Local Tooling (MCP & Skills)
- **`context7` (MCP):** Call `resolve-library-id` then `query-docs` before writing code against Express, `@modelcontextprotocol/sdk`, Zod, Drizzle, Vercel AI SDK, or ESLint.
- **`ponytail` (skill):** Smallest complete change; no speculative abstractions or bloat.
- **`caveman` / `caveman-review` (skill):** Run compressed diff review before finishing a branch.
- **`understand` / `understand-diff` (skill):** Use for codebase orientation and diff summaries.

## Git Workflow
- **Branches:** Always work on a new branch named `feature_<Number>_<Name_of_feature>` (e.g., `feature_0_foundations`, `feature_1_data_auth_api`). Never commit feature work directly to `main`.
- **Commits:** Prefix every commit with `(feature)`, `(fix)`, `(docs)`, `(test)`, `(chore)`, or `(refactor)` followed by a concise imperative summary.
- **Micro-commits:** Each commit must be one meaningful, self-contained, working unit (e.g., module + tests, config set, doc)—never one-word doc tweaks and never one giant dump. Run `npm run check` before committing.
