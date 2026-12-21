# Twiggy Genie

**India AI Open — AI Engineer Track**

Twiggy Genie is a full-stack conversational food-ordering application combining:
1. A **Twiggy Commerce Backend** (REST APIs, durable Turso/libSQL persistence with local SQLite dev fallback, scrypt auth, safety guardrails, ETA calculation, SSE live order tracking, group orders).
2. A **Remote MCP Server** at `/mcp` built with the official TypeScript `@modelcontextprotocol/sdk` over Streamable HTTP with per-user Bearer token authentication and the **exact 8 required tools**.
3. A **Genie AI Web Application** (React + Tailwind CSS + server-side `@google/genai` Interactions API streaming client calling the real `/mcp` server).

---

## Implementation Status

| Requirement | Status | Notes |
| --- | --- | --- |
| **M1** Authentication, Profiles & `POST /api/eval/token` | Implemented & Tested | scrypt password hashing, HMAC-SHA256 hashed opaque bearer tokens, profile persistence, strict per-user isolation |
| **M2** Commerce REST API & Order Lifecycle | Implemented & Tested | Filters (cuisine, veg, Jain, price, rating, city, ETA, `sortBy`, dish-level search/spice/price), `GET /api/restaurants/meta`, Haversine ETA, closed-restaurant rejection, `WALLET` + special instructions, safe reorder (`POST /api/orders/:id/reorder`), simulator `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED` |
| **M3** Remote MCP Server (`/mcp`, Streamable HTTP, 8 exact tools) | Implemented & Tested | Verified with official `@modelcontextprotocol/sdk` `Client` + `StreamableHTTPClientTransport`, Bearer-hash keyed rate limiting |
| **M4** Genie AI Agent (Gemini + real MCP client) | Implemented & Verified | Uses `@google/genai` Interactions API (`gemini-3.5-flash-lite` default, override via `GEMINI_MODEL`) + SSE streaming calling live `/mcp`. Verified across a real 5-turn search → menu → add → qty update + preview → explicit confirm place → track conversation |
| **M5** Code-Level Safety Guardrails | Implemented & Tested | Allergen blocking (all 8 allergens + synonyms + fail-closed `NULL` allergen metadata), veg/Jain/eggetarian/nonveg, conflicting veg-only/nonveg metadata block (including time-based recommendations), unknown-diet fail-closed, deceptive-description override, budget & exact >₹2,000 boundary, expanded restaurant & dish prompt-injection sanitization |
| **M6** Automated Evaluation Framework | Implemented & Run | 42 end-to-end cases executed against live `/mcp` server (`npm run eval`) |
| **G1** Streaming & Visible Tool Trace | Implemented | Real-time SSE token deltas + expandable MCP tool trace panel + saved conversation history selector |
| **G2** User-Specific Preference Memory | Implemented | Persists last restaurant, spice level, and order summary strictly scoped per user |
| **G3** Live Order Tracking (SSE) | Implemented | Per-user `/api/orders/events` SSE stream authenticated via `Authorization: Bearer` header (never URL query strings) with live status simulator |
| **Bonus A** Voice Ordering | Implemented | Browser Web Speech API input + `speechSynthesis` read-aloud toggle |
| **Bonus B** Hinglish Support | Implemented | System prompt & quick starters support Hinglish / Hindi / English |
| **Bonus C** Group Orders | Implemented & Tested | Shareable code & deep-link (`?group=CODE`) rooms, per-member dietary safety checks, owner/organizer item removal (`DELETE /api/groups/:code/items/:itemId`), organizer cart handoff |
| **Bonus D** Time-Based Recommendations | Implemented & Tested | Local hour-based Breakfast / Lunch / Evening Snacks / Dinner picks filtered by user diet, allergens, and veg-only conflict check |

> **Judge Walkthrough:** See [`DEMO_WALKTHROUGH.md`](./DEMO_WALKTHROUGH.md) for a repeatable 20-minute demo script, real bugs caught and fixed, and honest disclosures.

> **Dataset Disclosure:** The official external competition files (120 restaurants, 3,000 dishes, 40 sample intents) were **not present** in this repository workspace. Twiggy Genie keeps its built-in development seed (`data_source = 'seed_dev'`, 12 restaurants and 39 dishes) intact by default, and also provides a separate, clearly labelled **synthetic fallback dataset** (`data_source = 'synthetic_fallback'`, 120 restaurants and 3,000 dishes at `data/synthetic/*.json`). Synthetic data is **never** labelled as official competition data. Import the official dataset anytime using `npm run db:import`.

---

## Tech Stack (Free-Tier Friendly)

- **Frontend:** React 19, TypeScript, Vite, Tailwind CSS v4, Lucide Icons
- **Backend:** Node.js 22, Express 4, TypeScript (`tsx`)
- **Database:** **Turso (libSQL)** via official `@libsql/client` for durable production persistence (`TURSO_DATABASE_URL` + `TURSO_AUTH_TOKEN`), with local SQLite (`better-sqlite3`, WAL + foreign keys) strictly as a non-production development/test fallback. Production fails closed if Turso configuration is missing.
- **MCP:** `@modelcontextprotocol/sdk` (v1.32.3, `StreamableHTTPServerTransport`) + Zod validation
- **AI Agent:** `@google/genai` (Interactions API, `gemini-3.5-flash-lite` default, server-side only)
- **Testing:** Vitest + official MCP TypeScript client

---

## Quick Start (Local)

```bash
npm install
cp .env.example .env
# Add your GEMINI_API_KEY in .env for live Genie AI chat
npm run dev
```

App URL: `http://localhost:3000`
Remote MCP endpoint: `http://localhost:3000/mcp`

### Environment Variables (`.env.example`)

| Variable | Required? | Default | Description |
| --- | --- | --- | --- |
| `GEMINI_API_KEY` | Yes (for Genie chat) | — | Free-tier Gemini API key (server-side only, never exposed to browser) |
| `TOKEN_PEPPER` | Strongly recommended in prod | Auto-file `<db-dir>/.token_pepper` | Secret string (>=32 hex chars) used to HMAC-SHA256 hash Bearer session tokens across restarts |
| `APP_URL` | Yes in prod | `http://localhost:3000` | Hosted public HTTPS origin (no trailing slash) used for strict CORS allowlisting |
| `NODE_ENV` | Yes in prod | `development` | `production` serves built SPA from `dist/`, enables HSTS over HTTPS, and hides raw 500 details |
| `DATASET_MODE` | Recommended | `dev` (demo deploy: `synthetic`) | `dev` (12/39 seed), `synthetic` (120/3,000 synthetic fallback — **NOT official**), or `official` |
| `TURSO_DATABASE_URL` | **Required in prod** | — | Durable Turso/libSQL URL (`libsql://<db>-<org>.turso.io`). Production refuses to start if missing. |
| `TURSO_AUTH_TOKEN` | **Required for remote Turso** | — | Turso auth token (server-side only, never exposed to browser or Git) |
| `DATABASE_PATH` | Dev/test only | `./data/twiggy.db` | Local SQLite fallback path (used only outside production when `TURSO_DATABASE_URL` is unset) |
| `PORT` | Optional | `3000` | HTTP server listen port (auto-injected by Render/Cloud Run) |
| `CONFIRMATION_TTL_MINUTES` | Optional | `10` | Expiry window (minutes) for single-use confirmation IDs |
| `HIGH_VALUE_ORDER_THRESHOLD` | Optional | `2000` | Extra explicit confirmation threshold in INR |
| `GEMINI_MODEL` | Optional | `gemini-3.5-flash-lite` | Gemini model alias override (`gemini-helium` has a tighter 20 RPD free-tier cap) |

---

## Dataset Modes & Importing the Official Dataset (120 Restaurants / 3,000 Dishes)

Switch between the three clearly labelled dataset sources:

```bash
# 1. Regenerate standalone synthetic fallback JSON files (NOT official)
npm run db:generate-synthetic

# 2. Seed SQLite with the 120-restaurant / 3,000-dish synthetic fallback dataset
npm run db:seed-synthetic

# 3. Switch back to the built-in 12-restaurant / 39-dish development seed
npm run db:seed-dev

# 4. Import official competition JSON or CSV files from data/import/
npm run db:import
# or specify exact paths:
npm run db:import -- --restaurants=./data/import/restaurants.json --dishes=./data/import/dishes.json
```

Startup mode is controlled by `DATASET_MODE=dev|synthetic|official` in `.env` (default `dev`). In `synthetic` mode, the server will not overwrite an already-imported `official_import` catalog. The importer uses an RFC-4180 CSV parser (supporting quoted commas, escaped quotes, and embedded newlines), preserves `null` allergen/Jain metadata for fail-closed checks (`"none"`/`[]` → explicit `'[]'`), skips orphan dishes cleanly, keeps historical venues referenced by past orders (marked closed) to preserve foreign keys, reports `metadataWarnings`, refuses to tag records marked `synthetic_fallback` as `official_import`, and sets `dataset_meta.source = 'official_import'` only for official imports.

---

## Obtaining an Evaluation Token

```bash
curl -X POST http://localhost:3000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanuts"],"city":"Bangalore","budget":500}'
```

Supported diets: `veg`, `jain`, `eggetarian`, `nonveg`.
Returns `{ "token": "tg_...", "user": { ... } }`. Use this token as `Authorization: Bearer <token>` against both `/api/*` and `/mcp`.

---

## Exact Remote MCP Tools (`/mcp`, Streamable HTTP)

| Tool Name | Purpose |
| --- | --- |
| `search_restaurants` | Filter restaurants by query, city, cuisine, veg/Jain, rating, price, ETA, open status |
| `get_menu` | Retrieve restaurant dishes with dietary, Jain, spice, allergen metadata (`safeOnly` defaults to `true`) |
| `add_to_cart` | Validate dietary/allergen/unknown-diet/closed-venue rules and add dish; invalidates old confirmation IDs |
| `view_cart` | Return authenticated user cart, subtotal, GST (5%), delivery fee, total, ETA, and budget flags |
| `preview_order` | Re-validate all items and issue a single-use, expiring confirmation ID bound to cart snapshot hash |
| `place_order` | Require valid, unexpired, single-use confirmation ID matching user & cart; enforce >₹2,000 and budget acks |
| `track_order` | Return current status, ETA, and status history for the authenticated user |
| `cancel_order` | Cancel eligible (`PLACED` or `ACCEPTED`) orders belonging to the authenticated user |

---

## Tests & Automated Evaluation Results

Run locally:

```bash
npm run lint     # TypeScript check
npm test         # Vitest unit & integration suite (includes real MCP client)
npm run eval     # 42-case end-to-end MCP evaluation harness
npm run build    # Production Vite frontend + esbuild server bundle
```

### Actual Measured Results (Latest Run)

**Automated Test Suite (`npm test`):**
- **38 / 38 tests passed, 1 skipped** across 4 test files (`tests/guardrails_and_security.test.ts`: 16 passed; `tests/hardening_and_features.test.ts`: 9 passed; `tests/synthetic_dataset.test.ts`: 4 passed; `tests/turso_persistence.test.ts`: 9 passed, 1 remote Turso cloud test skipped because live credentials are not configured in this workspace)
- Covers: all 8 allergens + synonyms, missing/null allergen metadata fail-closed, all 4 diets, unknown diet fail-closed, conflicting veg-only/nonveg metadata (including time-based recommendations), Jain strict enforcement, restaurant & dish prompt-injection sanitization + delimiter breakout stripping, hidden-test injection payloads, RFC-4180 CSV parser, HTTP security headers (`Permissions-Policy`, `COOP`, `nosniff`, no `X-Powered-By`), sliding-window rate limiting (`429 RATE_LIMITED` + `Retry-After`), `GET /api/restaurants/meta`, `sortBy` (`rating`, `eta`, `price_asc`), strict dish-level `maxPrice`, `WALLET` payment + `specialInstructions`, safe reorder (`POST /api/orders/:id/reorder`), authorized group item removal (`DELETE /api/groups/:code/items/:itemId`), flagship prompt multi-constraint verification, 120/3,000 synthetic dataset search/filter latency check, DB migrations v1/v2 (including legacy `NOT NULL allergens_json` upgrade on `@libsql/client`), restart persistence (`close()` → reopen) for auth/profiles/carts/orders/group orders, transaction rollback atomicity, fail-closed `DbConfigError` when production lacks `TURSO_DATABASE_URL` or remote URL lacks `TURSO_AUTH_TOKEN`, signup/login/logout, `POST /api/eval/token`, unauthenticated `/mcp` 401 check, all 8 exact MCP tools over Streamable HTTP, `NaN` quantity rejection, cart-update dietary/open revalidation, price-change confirmation invalidation (`PRICE_CHANGED_AFTER_PREVIEW`), ₹1,999/₹2,000/₹2,001 boundary, UTC expiry parsing, missing/stale/qty-drift/removed-item/profile-change/reused/expired/cross-user confirmation ID rejection, concurrent duplicate `place_order` race (`Promise.all` & `Promise.allSettled` across 5 simultaneous calls on `@libsql/client`), closed restaurant rejection, full order lifecycle, shared group orders, exact 120/3,000 deterministic synthetic dataset counts, zero orphan dishes, pure-veg consistency, adversarial & deceptive metadata checks, and importer refusal to tag synthetic JSON as `official_import`.

**End-to-End Evaluation (`npm run eval`, direct `/mcp` Streamable HTTP mode):**
- **Cases Run:** 42 (official 40-intent file not present in workspace)
- **Task Success Rate:** **42 / 42 (100.0%)**
- **Constraint Violations:** 0
- **Allergen Violations:** 0
- **Dietary Violations:** 0
- **Budget Violations:** 0
- **Average Tool Calls / Task:** 1.76
- **Average Latency / Task:** 37.5 ms
- **AI Cost:** $0.00 (deterministic MCP protocol evaluation).

---

## Deployment (Free Tier & Durable Turso Persistence)

Includes `Dockerfile`, `.dockerignore`, and `render.yaml` configured for **`DATASET_MODE=synthetic`** (the 120-restaurant / 3,000-dish **synthetic fallback** dataset — **NOT official competition data**) and durable **Turso (libSQL)** storage.

1. Push repository to GitHub (`.gitignore` and `.dockerignore` exclude `.env`, `data/*.db*`, and `data/.token_pepper`).
2. Create a free-tier Turso database and copy its `TURSO_DATABASE_URL` (`libsql://...`) and `TURSO_AUTH_TOKEN`.
3. Connect repo on Render (`render.yaml` configures `npm install && npm run build`, `npm start` → `node dist/server.js`, health check `/api/health`, `DATASET_MODE=synthetic`, `GEMINI_MODEL=gemini-3.5-flash-lite`, and auto-generated `TOKEN_PEPPER`).
4. Set `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, `GEMINI_API_KEY`, and `APP_URL` (your assigned `https://<service>.onrender.com` URL) in the host dashboard.
5. **Remote MCP endpoint:** `https://<service>.onrender.com/mcp` (Streamable HTTP, `POST` with `Authorization: Bearer <token>`, `OPTIONS` preflight supported for `APP_URL`).
6. **Fail-closed safety:** If `NODE_ENV=production` is started without `TURSO_DATABASE_URL` (or with a remote URL missing `TURSO_AUTH_TOKEN`), startup exits immediately with `DbConfigError` instead of silently falling back to ephemeral local SQLite.
7. **Remote cloud verification note:** Local `@libsql/client` (`file:`) adapter behavior, migrations, restart persistence, rollbacks, and concurrency are verified in this workspace. Remote Turso cloud persistence has **not** yet been tested against a live Turso instance because `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` were not present here — run `npm test` with those env vars set to execute the included live cloud smoke test.

---

## Known Limitations & AI Disclosure

- Official competition dataset files (120 restaurants, 3,000 dishes, 40 intents) were unavailable in the workspace; the 12/39 `seed_dev` catalog remains active by default, a clearly labelled 120/3,000 `synthetic_fallback` dataset is available via `DATASET_MODE=synthetic` or `npm run db:seed-synthetic`, and official files can be loaded anytime with `npm run db:import`.
- Live Genie chat (`POST /api/genie/chat`) requires `GEMINI_API_KEY` in the runtime environment. Without it, the endpoint transparently returns a configuration error rather than mocking AI replies.
- Voice input uses browser Web Speech API (`SpeechRecognition`), which is best supported in Chromium-based browsers.
- AI assistance was used during architecture, code generation, testing, and documentation review.
