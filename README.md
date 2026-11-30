# NightLink — increment 1 demo

A Russian-language, mobile-first Telegram Mini App-style subscription console for Happ. This increment is a runnable **subscription lifecycle simulator**, not a live VPN service. It preserves the repository's existing Next.js App Router + PostgreSQL + Drizzle stack and adds TanStack Query, a database-backed outbox, a local demo session, and an explicitly non-networked gateway adapter.

## What works in this increment

- Russian NightLink Mini App UI with Главная / Подписка / Поддержка, safe-area spacing, visible keyboard focus, reduced-motion support, and layouts designed for 320–460px widths.
- Server catalog with exact 30 / 60 / 90 day periods and demo prices in Stars (79 / 149 / 209 XTR). Prices are snapshots on each order; they are not live Telegram prices.
- Local-only demo cookie session. The cookie is HttpOnly and random; only its SHA-256 hash is stored. No client-provided Telegram ID is accepted.
- Owned order retrieval, server-side price snapshots, duplicate-safe demo payment records, per-user renewal serialization, unique entitlement grants, a durable PostgreSQL outbox, retry/backoff state, and a polling worker.
- Simulated success, cancellation, amount mismatch, provisioning failure, retry, URL rotation, and expiry/revocation paths.
- Opaque 256-bit subscription tokens, SHA-256 lookup hashes, AES-GCM encrypted token storage for owner re-delivery, explicit no-store subscription responses, and rate limits on public endpoints.
- Separate ingress and upstream health fields. Both are unconfigured in the demo; neither is reported as healthy.
- Drizzle schema, generated SQL migrations, seed command, domain tests, Docker Compose, runbook, and limitations.

## Quick start with Docker Compose

Requirements: Docker Engine with Compose v2.

```sh
cp .env.example .env
docker compose up --build
```

Open <http://localhost:3000>. Compose starts PostgreSQL, applies the Drizzle schema with `drizzle-kit push`, starts the Next.js development server, and runs the durable outbox worker. The catalog is seeded idempotently on the first `GET /api/plans` (or with the seed command below).

For an already-running local PostgreSQL instance instead:

```sh
cp .env.example .env
# Set DATABASE_URL to your local PostgreSQL database.
npm ci
npx drizzle-kit push
npm exec -- tsx scripts/seed.ts
npm run dev
```

In another terminal, run the worker if you want to observe queue recovery separately:

```sh
npm exec -- tsx scripts/worker.ts
```

When no `SUBSCRIPTION_TOKEN_ENCRYPTION_KEY` is configured, a local-development-only key is derived from `DATABASE_URL`. Production requires a separately managed 32-byte key; never reuse the local derivation.

## Demo flow

1. Open the app in a non-production Next.js runtime. A server-issued demo session is created automatically.
2. Choose a tariff. The API accepts the plan code only; amount and duration come from the database catalog.
3. On the confirmation screen choose one explicit simulator outcome:
   - **Оплата успешна** — records a demo XTR payment and queues one provisioning job.
   - **Оплата отменена** — cancels the pending order without creating a payment.
   - **Сбой выдачи доступа** — records payment and entitlement, then marks provisioning as support-required. Retry uses the same order and grant.
   - **Несовпадение суммы** — returns a payment mismatch and does not grant access.
4. The successful demo job creates a stable personal subscription URL. Copying it is supported; the endpoint intentionally returns a comment-only demo response, not an importable proxy node.
5. Renewals extend from `max(now, current expiry)` in exact 24-hour days and keep the URL stable. The subscription page also has a clearly labeled local-only expiry simulator.

No Stars are charged. A Mini App invoice callback is not implemented and no callback is treated as authoritative payment confirmation.

## Commands

```sh
# Apply current schema directly to PostgreSQL (sandbox/local increment-1 workflow)
npx drizzle-kit push

# Regenerate checked-in SQL migration artifacts after schema edits
npx drizzle-kit generate --name nightlink_demo

# Seed catalog and unconfigured health placeholders
npm exec -- tsx scripts/seed.ts

# Domain invariants (exact periods, renewal base, expiry boundary, order transitions)
npm exec -- tsx --test tests/domain.test.ts

# Durable demo worker
npm exec -- tsx scripts/worker.ts

# Required app validation
npx next typegen
npm exec tsc -- --noEmit --pretty false
npm run build
```

## API contract (increment 1)

All application JSON errors use `{ "error": { "code": "...", "message": "..." } }`. Account routes derive ownership from the server-side demo session cookie.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/openapi` | Machine-readable OpenAPI 3.1 contract |
| GET | `/api/config` | Demo flags and separate health states |
| GET | `/api/plans` | Server-owned XTR plan catalog |
| POST | `/api/demo/session` | Local demo session only; disabled in production |
| GET | `/api/me` | Own display name, subscription, safe latest order reference |
| POST | `/api/orders` | Create an owned order using a plan code and idempotency key |
| GET | `/api/orders/{id}` | Read an owned order only |
| POST | `/api/orders/{id}/demo-pay` | Explicit demo success/cancel/mismatch/failure scenarios |
| POST | `/api/orders/{id}/retry` | Retry a failed provisioning job owned by the session |
| GET | `/api/me/subscription` | Re-deliver the owner's stable URL and lifecycle state |
| POST | `/api/me/subscription/rotate-url` | Explicitly rotate that owner's URL; old URL is invalidated |
| POST | `/api/demo/expire` | Local-only expiry/revocation scenario |
| GET | `/sub/{token}` | Public opaque demo subscription endpoint; no-store |
| GET | `/api/health` | PostgreSQL liveness check |

## Data and state boundaries

`users`, `plans`, `orders`, `payments`, `entitlements`, `entitlement_grants`, `gateway_credentials`, `subscription_urls`, `outbox_jobs`, `audit_events`, and `gateway_health` have separate responsibilities. A single entitlement row is the current aggregate; `entitlement_grants` is the unique-per-order duration ledger. Order/payment success and outbox enqueue happen in the same PostgreSQL transaction. Outbox work is idempotent by key, and the demo adapter's client reference is deterministic per user.

The expiry worker records desired vs observed gateway state. Revocation jobs re-check the latest entitlement under a per-user PostgreSQL advisory lock, so a stale expiry job cannot override a later renewal. The demo adapter makes no network call and cannot terminate any live connection.

## Security configuration

- `DEMO_AUTH_ENABLED=true` is valid only outside production. If it is explicitly true when `NODE_ENV=production`, the server throws during initialization. In production, implement Telegram `initData` verification before enabling account routes.
- Production must set `SUBSCRIPTION_TOKEN_ENCRYPTION_KEY` to a dedicated 32-byte secret and `NIGHTLINK_PUBLIC_URL` to the HTTPS public origin. Do not commit either value.
- The raw subscription token is not logged or stored in plaintext. The public endpoint stores/compares only the token hash; encrypted storage exists only for authenticated re-delivery.
- The public subscription body is `Cache-Control: no-store`; profile access is a bearer secret. Do not put it in diagnostics or analytics.
- The current rate limiter is process-local and suitable only for this single-process demo. Use a shared durable limiter before a horizontally scaled public deployment.

## Architecture note

The inspected repository is a Next.js/Drizzle starter, so increment 1 extends that working stack rather than replacing it with a parallel FastAPI/Vite application. The web API is in `src/app/api`, schema in `src/db/schema.ts`, worker logic in `src/lib/provisioning.ts`, and runnable worker in `scripts/worker.ts`. The first increment intentionally does not claim the Telegram bot, Telegram `initData` authentication, Telegram Stars, or a staging gateway integration are complete.

## Verification

The automated domain tests cover exact 24-hour plan lengths, renewal from the later of now/current expiry, inclusive expiry, and explicit order transition rules. Run them with the command above. The route/database flows are designed for manual verification using the Compose stack. No real Happ client import, VPN egress, ingress reachability, existing-connection teardown, Telegram payment, bot notification, or staging gateway test has been performed; see [limitations](docs/LIMITATIONS.md).
