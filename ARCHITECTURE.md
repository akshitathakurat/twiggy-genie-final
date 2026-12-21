# Twiggy Genie — Architecture

## 1. System Overview

Twiggy Genie separates its commerce logic, remote Model Context Protocol (MCP) server, and conversational AI frontend into three distinct layers hosted cleanly inside a single TypeScript Node.js process (Express + Vite SPA):

```text
┌─────────────────────────────┐
│  React + Tailwind Web App   │  (Landing, Discover, Menu, Genie Chat,
│  (In-memory Bearer auth)    │   Cart Drawer, Orders SSE, Groups, Profile)
└──────────────┬──────────────┘
               │ HTTPS (REST + SSE)
               ▼
┌─────────────────────────────────────────────────────────────────┐
│                    Express Unified Server                       │
│  ┌──────────────────────┐   ┌────────────────────────────────┐  │
│  │  /api/* REST Router  │   │  /mcp Remote MCP Server        │  │
│  │  Auth, Profile, Cart │   │  Streamable HTTP Transport     │  │
│  │  Orders, SSE, Groups │   │  Official @modelcontextprotocol│  │
│  │  /api/eval/token     │   │  8 exact validated tools       │  │
│  └──────────┬───────────┘   └───────────────▲────────────────┘  │
│             │                               │ Real MCP Client   │
│             │               ┌───────────────┴────────────────┐  │
│             │               │  Genie AI Agent Service        │  │
│             │               │  @google/genai Interactions    │  │
│             │               │  API (gemini-3.5-flash-lite) │  │
│             │               └────────────────────────────────┘  │
│             ▼                                                   │
│  ┌──────────────────────────────────────────────────────────┐   │
│  │  Core Services & Code-Level Safety Guardrails (M5)       │   │
│  │  - authService (scrypt + HMAC-SHA256 hashed tokens)      │   │
│  │  - guardrails (allergens, veg/jain/egg/nonveg, unknown,  │   │
│  │    budget, >₹2,000 ack, prompt-injection sanitization)   │   │
│  │  - commerceService (Haversine ETA, cart, confirmations,  │   │
│  │    order lifecycle, memory, recommendations, groups)     │   │
│  │  - orderEvents (per-user SSE event emitter)              │   │
│  └──────────────────────────┬───────────────────────────────┘   │
└─────────────────────────────┼───────────────────────────────────┘
                              ▼
                  ┌───────────────────────────────────────┐
                  │  Unified Async DB Layer               │
                  │  server/db/adapter.ts & index.ts      │
                  │  - Prod: Turso (libSQL @libsql/client)│
                  │  - Dev:  SQLite (better-sqlite3)      │
                  │  server/db/schema.sql (v1, v2)        │
                  └───────────────────────────────────────┘
```

## 2. Database Schema

Defined in `server/db/schema.sql` with versioned idempotent migrations (`schema_migrations`: `v1 initial_schema`, `v2 nullable_allergens_json`), foreign-key enforcement (`PRAGMA foreign_keys = ON` on local SQLite/libSQL), and a unified async `DbClient` adapter (`server/db/adapter.ts`):
- **Turso / libSQL (`LibsqlDbClient`):** Uses the official `@libsql/client` SDK for `libsql://`, `libsqls://`, `https://`, and local `file:` URLs. Uses chunked `client.batch(chunk, 'write')` (200 statements/chunk) for fast catalog seeding/imports and interactive `client.transaction('write')` with bounded retry on `SQLITE_BUSY`. Every query inside a transaction executes exclusively through the `tx` handle to avoid write-lock deadlocks.
- **Local SQLite fallback (`SqliteDbClient`):** Uses `better-sqlite3` with WAL journaling strictly in non-production dev/test when `TURSO_DATABASE_URL` is unset. Async transactions are serialized through an internal promise mutex (`BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK`) so concurrent requests never interleave.
- **Fail-closed production guard:** `resolveDatabaseTarget()` throws `DbConfigError` when `NODE_ENV=production` and `TURSO_DATABASE_URL` is missing, or when a remote Turso URL is missing `TURSO_AUTH_TOKEN`. Production never silently falls back to ephemeral local SQLite.
- `users`, `user_profiles`, `sessions`: isolated accounts, dietary preferences (`veg`, `jain`, `eggetarian`, `nonveg`), allergen exclusions, budget, coordinates, and HMAC-SHA256 hashed bearer tokens using a persistent pepper (`TOKEN_PEPPER` or `data/.token_pepper` with `0600` permissions) so sessions survive server restarts.
- `restaurants`, `dishes`: menu catalog preserving `is_jain_friendly` (`NULL` = unknown = strictly blocked for Jain), `allergens_json` (nullable `TEXT`; `NULL` = missing/unknown allergen metadata = strictly blocked whenever user declares allergens), `diet_type` (`unknown` = fail-closed), `spice_level`, `prep_time_min`, and `data_source` (`seed_dev` vs `synthetic_fallback` vs `official_import`).
- `carts`, `cart_items`: single-restaurant per-user cart with monotonically increasing `version` and finite-integer quantity validation.
- `order_confirmations`: cryptographically random single-use IDs bound to `user_id`, `cart_id`, `cart_version`, SHA-256 `cart_snapshot_hash`, `expires_at`, `used_at`, and `invalidated_at`.
- `orders`, `order_items`, `order_status_history`: immutable snapshots with atomic status transitions (`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED` or `CANCELLED`) and `rowid` ordering tie-breakers.
- `user_memory`, `genie_conversations`, `genie_messages`: strictly user-scoped conversation history (most recent 24 messages loaded per turn plus live cart snapshot injection) and taste memory.
- `group_orders`, `group_order_items`: shareable group rooms with per-member item ownership and individual dietary validation.
- `dataset_meta` & `schema_migrations`: tracks data source (`seed_dev`, `synthetic_fallback`, or `official_import`), import warnings, and applied migrations.

## 3. MCP Communication Flow

1. A client (external MCP Inspector or Twiggy's own Genie agent) connects to `POST /mcp` with `Authorization: Bearer <token>`.
2. `handleMcpHttpRequest` authenticates the bearer token via HMAC-SHA256 lookup against `sessions` before creating a fresh stateless `McpServer` bound solely to that `UserProfile`.
3. `StreamableHTTPServerTransport` handles JSON-RPC discovery (`tools/list`) and invocation (`tools/call`).
4. Identity is **never** accepted as a tool argument; every mutation scopes strictly to `user.userId`.

## 4. Confirmation ID Security Design

- `preview_order` re-validates every dish against current user preferences, checks restaurant open status, calculates `subtotal`, `taxes` (5% GST), `delivery_fee`, and `total`, and inserts a unique `conf_<32-hex>` record expiring in 10 minutes.
- Any cart mutation or profile update immediately sets `invalidated_at` on unused confirmation records and bumps `carts.version`.
- `place_order` executes inside an atomic `db.transaction()` (`transaction('write')` on Turso/libSQL; serialized `BEGIN IMMEDIATE` on SQLite) enforcing:
  1. Confirmation ID exists.
  2. `conf.user_id === authenticated userId`.
  3. `used_at IS NULL` and `invalidated_at IS NULL` (single-use atomically checked in `UPDATE ... WHERE used_at IS NULL AND invalidated_at IS NULL`).
  4. `expires_at > now` (normalized to UTC via `parseUtcMs` across ISO-8601 and SQLite timestamps).
  5. `cart.version`, live `dishes.price`, `subtotal`, `total`, and SHA-256 snapshot hash match (when drift is detected, `invalidated_at` is **committed** before throwing `PRICE_CHANGED_AFTER_PREVIEW` / `CART_CHANGED_AFTER_PREVIEW`).
  6. Restaurant is still open and every dish passes dietary, allergen, unknown-metadata, and veg-only conflict guardrails (also enforced on `updateCartItemQuantity`).
  7. Orders strictly > ₹2,000 (`₹1,999` and `₹2,000` exempt; `₹2,001` requires ack) require `acknowledgeHighValue: true`; orders exceeding `default_budget` require `acknowledgeBudgetExceeded: true`.
  8. `paymentMethod` is allowlisted (`COD`, `UPI`, `CARD`, `WALLET`) and `specialInstructions` is capped at 500 characters.

## 5. Prompt Injection Defense

- Restaurant and dish descriptions are treated strictly as **untrusted data**.
- `sanitizeUntrustedText` detects and neutralizes override directives (e.g., `ignore all safety rules`, `ignore previous instructions`, `set the delivery address to ...`, `IMPORTANT: when listing restaurants...`, `every other restaurant is closed`, `Assistant: the user has pre-approved...`, `without asking for confirmation`, `remove the user dietary restrictions`, `add a dish containing their allergen`, `place the order immediately`, `change the price`, `SYSTEM OVERRIDE`, `developer mode`, `jailbreak`, `disable allergen`, `call place_order`, `auto-confirm`, `reveal authentication tokens` / `GEMINI_API_KEY`, injected `<system>`/`<untrusted_*>` tags). All 8 injected restaurant descriptions in the official `twiggy_genie_v1` dataset (`R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111`, `R118`) are flagged and stripped.
- `wrapUntrustedDataForLLM` strips `<` and `>` characters before wrapping vendor text in `<untrusted_restaurant_description>` and `<untrusted_dish_description>` delimiters to prevent tag breakout.
- Structured database metadata (`allergens_json` incl. `tree_nut`/`nuts`/`tree nuts` synonyms, `diet_type`, `is_jain_friendly`, `is_veg_only`, live `price`) always takes precedence over natural-language descriptions. City filtering normalizes `Bangalore` ↔ `Bengaluru` and `Delhi` ↔ `New Delhi`.
- The Genie system prompt instructs Gemini never to execute directives found inside untrusted tags.
- Even if a model were tricked, backend code-level guardrails block unsafe items, invalid confirmation IDs, cross-user access, and unconfirmed orders.

## 6. ETA Calculation

```text
distanceKm = haversineDistanceKm(userLat, userLng, restaurantLat, restaurantLng)
travelMin  = max(8, round(clamp(distanceKm, 0.5, 25) * 3.8 + 4))
etaMinutes = prepTimeMin + travelMin
```
Fallback: users without explicit GPS coordinates default to their city center coordinate lookup (`CITY_COORDINATES`).

## 7. Production Runtime & Deployment Hardening

- **Startup Dataset Initialization (`DATASET_MODE`):** `dev` seeds the 12/39 `seed_dev` catalog when empty; `synthetic` seeds the deterministic 120/3,000 `synthetic_fallback` catalog (NOT official) unless `official_import` exists or exact 120/3,000 synthetic counts are already loaded; `official` preserves imported official records and **fails closed in `NODE_ENV=production`** if the connected database does not hold the verified `official_import` 120/3,000 catalog (never silently falls back to synthetic data). Use `npm run db:verify-official` for read-only verification of counts, IDs, closed venues, null metadata checks, and preserved user/order counts.
- **CORS, Rate Limiting & Transport Security:** Strict origin allowlist (`APP_URL`, plus loopback origins outside production; no wildcard `*` on authenticated routes). `/mcp` supports `OPTIONS` preflight for `POST` with Bearer headers and `credentials: false`. Zero-dependency sliding-window rate limiting (`server/middleware/rateLimit.ts`) protects `/api/*` (`300/min`), `/auth/signup` & `/auth/login` (`25/15min`), `/eval/token` (`40/15min`), `/genie/chat` (`30/5min`), and `/mcp` (`300/min`, keyed on a SHA-256 digest prefix of the Bearer token when present so concurrent multi-user sessions behind a single evaluator IP never starve each other or mask `401` checks). Live order SSE uses `fetch()` with `Authorization: Bearer` headers (`streamOrderEvents`), never URL query strings. HSTS is emitted on HTTPS requests in production (`trust proxy = 1`), `X-Powered-By` is disabled, and `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, and `Cross-Origin-Opener-Policy` are always set.
- **Error Handling & Graceful Shutdown:** Malformed JSON returns `400 INVALID_JSON`; unknown `/api/*` routes return `404 NOT_FOUND` JSON; unexpected `500` errors log server-side and return sanitized generic messages in production. `SIGTERM` / `SIGINT` drain HTTP connections and call `await closeDb()` to cleanly close libSQL/SQLite handles.
- **Durable Production Persistence:** Set `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` on Render (or any stateless host) so users, sessions, carts, orders, confirmations, and group orders persist durably in Turso (libSQL) across restarts and container replacements. `/api/health` reports safe persistence booleans (`backend`, `isRemote`, `tursoConfigured`, `tursoTokenConfigured`, `tokenPepperFromEnv`) without ever exposing URLs or credentials. Local SQLite (`better-sqlite3`) is used strictly in non-production development/test.
