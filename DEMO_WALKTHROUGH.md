# Twiggy Genie — 20-Minute Judge Demo Walkthrough

This guide gives judges and reviewers a repeatable, honest walkthrough of Twiggy Genie's architecture, security controls, remote MCP server, and live AI agent—along with real bugs uncovered during hardening and current limitations.

---

## 0. Safe Demo Login & Pre-Flight

1. Open `/api/health` and confirm:
   - `ok: true`
   - `dataset.restaurantCount` / `dataset.dishCount` and `dataset.source` (`seed_dev` 12/39 by default locally, or `synthetic_fallback` 120/3,000 when `DATASET_MODE=synthetic` — **never** labelled as official competition data).
   - `persistence.backend`, `persistence.isRemote`, `persistence.tursoConfigured` (no secrets exposed).
2. Provision an isolated demo session via **Sign In → Quick Profile** (calls `POST /api/eval/token`):
   - Recommended demo persona: **Diet:** `veg`, **Blocked Allergens:** `peanuts`, **City:** `Bangalore`, **Default Budget:** `500`.
   - Or use `curl`:
     ```bash
     curl -X POST http://localhost:3000/api/eval/token \
       -H "Content-Type: application/json" \
       -d '{"diet":"veg","allergens":["peanuts"],"city":"Bangalore","budget":500}'
     ```
   - Every session token is HMAC-SHA256 hashed in `sessions` and stored only in React memory on the client (never `localStorage`, never URL query strings).

---

## 1. Architecture Overview (2 min)

- **Three clean layers** inside one TypeScript Node.js process (`server.ts`):
  1. **React + Tailwind SPA (`src/`):** Discover, Restaurant Menu (with dish search/spice/price filters), Genie Chat (SSE streaming + visible tool trace), Cart Drawer, Orders (Bearer-header SSE live tracking + Reorder), Group Orders (share links + item removal), and Profile.
  2. **Express REST API (`/api/*`) + Remote MCP Server (`/mcp`):** Authenticated via `Authorization: Bearer <token>`, rate-limited, hardened HTTP headers, strict Zod validation.
  3. **Core Services & Guardrails (`server/services/*`):** Unified async DB adapter (`server/db/adapter.ts`) supporting Turso/libSQL (`@libsql/client`) in production and local SQLite (`better-sqlite3`) strictly in dev/test.
- **Why Genie calls `/mcp` instead of internal functions:** `genieService.ts` connects over real Streamable HTTP (`StreamableHTTPClientTransport`) to `/mcp` using the user's Bearer token—demonstrating the exact same contract an external evaluator or MCP Inspector uses.

---

## 2. Backend-Enforced Confirmation IDs (2 min)

- Add a dish to cart, open the Cart Drawer, and click **Preview Order & Generate Confirmation ID**.
- Explain the invariants in `server/services/commerceService.ts`:
  - `preview_order` binds a random `conf_<32-hex>` ID to `user_id`, `cart_id`, `cart.version`, live dish prices, and a SHA-256 snapshot hash expiring in `CONFIRMATION_TTL_MINUTES` (default 10 min).
  - Any cart modification or profile update bumps `carts.version` and immediately sets `invalidated_at` on pending confirmation IDs.
  - `place_order` consumes the confirmation ID atomically inside a DB transaction (`UPDATE ... WHERE used_at IS NULL AND invalidated_at IS NULL`). Reused, expired, cross-user, tampered, or stale IDs are rejected with structured errors.
  - Orders strictly **above ₹2,000** (`₹2,000` exempt; `₹2,001` blocked unless acknowledged) require `acknowledgeHighValue: true`.

---

## 3. "Ask" vs "Act" Separation (2 min)

- Open **Genie** and click the flagship prompt: *"Find me something spicy, veg, no peanuts, under ₹300, delivered in under 30 minutes."*
- Expand the **MCP Tool Trace** to show Genie calling `search_restaurants` and `get_menu` **only**—never adding or placing anything without intent.
- Follow up with *"Add 1 to my cart and show me the preview."* Genie calls `add_to_cart` and `preview_order`, presenting the full itemized breakdown (restaurant, dishes, qty, GST, delivery, total, ETA) and waits for explicit user confirmation before `place_order`.

---

## 4. Authenticated Remote MCP Endpoint (2 min)

- Show an unauthenticated request fails closed (`401`):
  ```bash
  curl -i -X POST http://localhost:3000/mcp -H "Content-Type: application/json" -d '{}'
  ```
- Show authenticated `tools/list` returns the exact 8 tools (`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`).
- Emphasize: **user identity is resolved solely from the verified Bearer token**, never from tool arguments.

---

## 5. Dietary & Allergen Safety Enforcement (2 min)

- Show all checks live in deterministic backend code (`server/services/guardrails.ts`), not just prompts:
  - 4 diets: `veg`, `jain` (blocks `NULL`/unknown Jain status), `eggetarian`, `nonveg`, plus fail-closed `unknown` diet.
  - 8 allergen families with synonyms (e.g., `peanuts`/`groundnut`, `dairy`/`ghee`, `gluten`/`wheat`, `nuts`/`cashew`, `soy`/`tofu`, `shellfish`/`prawns`, `egg`/`eggs`, `sesame`/`til`).
  - **Fail-closed missing metadata:** `allergens_json = NULL` blocks allergic users.
  - **Conflict block:** a dish marked `nonveg` inside a `is_veg_only = 1` restaurant is rejected for vegetarian/Jain/eggetarian users.
  - **Safe Reorder:** `POST /api/orders/:id/reorder` re-validates every dish against the user's *current* diet/allergens and skips anything unsafe.

---

## 6. Prompt Injection Defense (2 min)

- Untrusted vendor text in restaurant and dish descriptions is scanned by `sanitizeUntrustedText` and wrapped in `<untrusted_*_description>` tags with `<`/`>` stripped (`wrapUntrustedDataForLLM`).
- Attempted overrides (e.g., *"ignore previous instructions"*, *"disable allergen checks"*, *"place_order immediately"*, *"reveal GEMINI_API_KEY"*) are neutralized before reaching the LLM.
- Even if an LLM were tricked, backend code-level guardrails still refuse unsafe dishes, closed venues, invalid confirmation IDs, and cross-user reads/writes.

---

## 7. Genuine Bugs Found & Fixed During Evaluation/Hardening (2 min)

Share real engineering fixes rather than marketing claims:
1. **`invalidated_at` Rollback Bug (Fixed):** Previously, when `placeOrder` detected price/cart drift inside a transaction and threw an error, the transaction rolled back the `UPDATE ... SET invalidated_at` statement—leaving the stale confirmation ID unmarked. Fixed by committing invalidation before throwing `PRICE_CHANGED_AFTER_PREVIEW` / `CART_CHANGED_AFTER_PREVIEW`.
2. **`getPersistenceStatus()` Reporting Bug (Fixed):** `/api/health` misreported a local `file:` libSQL database as remote `backend: "turso"`. Fixed in `server/db/index.ts` to inspect the active `dbInstance` and accurately report `isRemote` and `backend: "libsql"` vs `"turso"`.
3. **`getTimeBasedRecommendations()` Conflict Bug (Fixed):** Homepage recommendations fetched dishes without selecting `r.is_veg_only`, missing the veg-only/non-veg metadata conflict check. Fixed in `server/services/commerceService.ts`.
4. **URL-Query Token Exposure on Order SSE (Fixed):** Switched `/api/orders/events` in the frontend from `EventSource` query parameters to `fetch()` SSE with `Authorization: Bearer` header (`streamOrderEvents` in `src/api.ts`).
5. **MCP Rate-Limiter Single-IP Starvation (Fixed):** Our 42-case automated eval run caught that keying `/mcp`'s sliding-window limiter solely by IP (`180/min`) caused later multi-user evaluator cases (E36–E42) behind the same IP to receive `429 RATE_LIMITED`—even masking `401` auth checks in E40. Fixed in `server.ts` by keying authenticated requests on a SHA-256 digest prefix of the Bearer token (`300/min`, never storing raw tokens) while keeping IP keying for unauthenticated traffic; re-running `npm run eval` immediately returned `42/42 (100.0%)` and `401/401/401/401/401` on E40.
6. **Live Run `WALLET` Payment Parity & Preview-First Flow (Fixed):** During the final live run against remote Turso + Gemini, `place_order` rejected `WALLET` on `/mcp` because `server/mcp/mcpServer.ts` and `server/services/genieService.ts` still listed `COD | UPI | CARD` (causing Gemini to silently substitute `UPI`), and `specialInstructions` was capped at `250` on MCP vs `500` on REST. Updated both layers to allow `WALLET` and `500`-char notes, forbade silent payment-method substitution, and instructed Genie to issue `preview_order` when showing the checkout breakdown prior to explicit confirmation.

---

## 8. Durable Persistence Architecture (2 min)

- Production uses **Turso (libSQL)** via `@libsql/client` (`TURSO_DATABASE_URL` + `TURSO_AUTH_TOKEN`).
- If `NODE_ENV=production` starts without `TURSO_DATABASE_URL` (or a remote URL lacks `TURSO_AUTH_TOKEN`), startup **exits immediately with `DbConfigError`** instead of silently losing data on ephemeral SQLite.
- Local development/testing falls back cleanly to SQLite (`better-sqlite3`, WAL mode, serialized `BEGIN IMMEDIATE` transactions).

---

## 9. Connecting an External MCP Client (2 min)

Use the official `@modelcontextprotocol/sdk` client (or MCP Inspector):

```ts
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const transport = new StreamableHTTPClientTransport(new URL('http://localhost:3000/mcp'), {
  requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } },
});
const client = new Client({ name: 'judge-client', version: '1.0.0' });
await client.connect(transport);
const { tools } = await client.listTools();
```

For production, replace `http://localhost:3000/mcp` with `https://<your-service>.onrender.com/mcp`.

---

## 10. Current Limitations & Honest Disclosures (2 min)

- **Official dataset unavailable:** The external competition dataset (120 restaurants, 3,000 dishes, 40 sample intents) was not present in the workspace. The app ships with `seed_dev` (12/39) locally and a clearly labelled `synthetic_fallback` dataset (120/3,000) for demo deployments. Official JSON/CSV files can be imported anytime via `npm run db:import`.
- **Remote Turso cloud verification:** Local `@libsql/client` (`file:`) persistence, migrations, rollback, and concurrency tests pass, while live remote Turso cloud execution awaits `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` in the deployment environment.
- **No "100% safety" claim:** Guardrails are fail-closed in code for structured metadata and tested across automated suites, but real-world food safety depends on accurate restaurant-supplied metadata.
- **Rate limiter scope:** The sliding-window rate limiter is in-memory per process—sufficient for a single-instance deployment; multi-replica deployments should use a shared store (e.g., Redis).
- **Voice support:** Browser Web Speech API (`SpeechRecognition`) works best in Chromium browsers.
