# Simpsons VPN — demo and staging preparation

A Russian-language, mobile-first **Telegram bot + Telegram Mini App** subscription console for Happ. The repository ships a long-polling bot (`scripts/bot.ts`) with `/start`, `/app`, `/status` and `/help` commands, a chat menu button that opens the Mini App, order notifications, and Mini App login verified server-side against Telegram `initData`. The web app itself remains a Next.js App Router + PostgreSQL + Drizzle stack with TanStack Query, a database-backed outbox, a local demo session fallback, and an explicitly non-networked gateway adapter.

## What works in this increment

- Telegram bot (long polling): command menu, welcome messages with a `web_app` button, persistent chat menu button, `/status` reading the caller's real subscription state, and best-effort push notifications when provisioning succeeds or fails permanently.
- Telegram Mini App login: the client sends `initData` from the official `telegram-web-app.js` SDK to `POST /api/auth/telegram`; the server verifies the HMAC signature with `TELEGRAM_BOT_TOKEN`, enforces `auth_date` freshness (24 h default), and issues the shared HttpOnly session cookie. A forged or tampered payload is rejected with `401`.
- Russian Simpsons VPN Mini App UI with Главная / Подписка / Баланс / Рефералы / Поддержка, plus Profile and Information, safe-area spacing, visible keyboard focus, reduced-motion support, and layouts designed for 320–460px widths.
- Server catalog with exact 30 / 60 / 90 day periods and demo prices in rubles (299 / 499 / 699 ₽). Prices are snapshots on each order; they are not live Telegram prices.
- Local-only demo cookie session, used automatically only outside Telegram. The cookie is HttpOnly and random; only its SHA-256 hash is stored. No client-provided Telegram ID is accepted anywhere.
- Owned order retrieval, server-side price snapshots, duplicate-safe demo payment records, per-user renewal serialization, unique entitlement grants, a durable PostgreSQL outbox, retry/backoff state, and a polling worker.
- Simulated success, cancellation, amount mismatch, provisioning failure, retry, URL rotation, and expiry/revocation paths.
- Opaque 256-bit subscription tokens, SHA-256 lookup hashes, AES-GCM encrypted token storage for owner re-delivery, explicit no-store subscription responses, and rate limits on public endpoints.
- Separate ingress and upstream health fields. Both are unconfigured in the demo; neither is reported as healthy.
- Drizzle schema, generated SQL migrations, seed command, domain tests, Docker Compose, runbook, and limitations.

## Quick start with Docker Compose

Requirements: Docker Engine with Compose v2.

```sh
cp .env.example .env
# Optional: set TELEGRAM_BOT_TOKEN (from @BotFather) and NIGHTLINK_PUBLIC_URL
# (HTTPS origin of the app) in .env to enable the bot and Mini App login.
docker compose up --build
```

Open <http://localhost:3000>. Compose starts PostgreSQL, applies the checked-in migrations with `drizzle-kit migrate`, starts the Next.js development server, runs the durable outbox worker, and starts the Telegram bot. Without `TELEGRAM_BOT_TOKEN` the bot exits cleanly with an explanation and the app falls back to the local demo session. The catalog is seeded idempotently on the first `GET /api/plans` (or with the seed command below).

### Telegram bot setup

1. Create a bot with [@BotFather](https://t.me/BotFather) (`/newbot`) and copy the token into `TELEGRAM_BOT_TOKEN` in `.env`.
2. Set `NIGHTLINK_PUBLIC_URL` to the **HTTPS** origin Telegram can reach (Telegram rejects plain HTTP for `web_app` buttons; use a tunnel such as ngrok or a deployed host for local testing). `TELEGRAM_WEBAPP_URL` can override the Mini App URL.
3. Start the bot: `npm run bot` (or the Compose `bot` service). It registers the command list, sets the chat menu button to the Mini App, and begins long polling.
4. Open the bot in Telegram and press `/start` — the inline button and the chat menu open the Mini App, which signs the user in automatically via `initData`.

For an already-running local PostgreSQL instance instead:

```sh
cp .env.example .env
# Set DATABASE_URL to your local PostgreSQL database.
npm ci
npx drizzle-kit migrate
npm exec -- tsx scripts/seed.ts
npm run dev
```

In another terminal, run the worker if you want to observe queue recovery separately:

```sh
npm exec -- tsx scripts/worker.ts
```

When no `SUBSCRIPTION_TOKEN_ENCRYPTION_KEY` is configured, a local-development-only key is derived from `DATABASE_URL`. Production requires a separately managed 32-byte key; never reuse the local derivation.


### Hydration and the Telegram SDK

The Telegram SDK loads after hydration; session initialization waits for the SDK so that a slow load cannot accidentally create a demo session instead of a Telegram session. If loading fails, reload the page or explicitly open a separate local demo session outside production.

Browser extensions can mutate the DOM before React loads. For example, `data-cursorland` and `cursor-hover` are inserted by the Cursorland extension, not Simpsons VPN. If hydration errors persist, disable that extension for the site or use a clean browser profile / private window without extensions.

### Updating a database created with the older `drizzle-kit push`

Back up the database first. Older Compose versions used `push` and have no migration journal, so **do not run `migrate` directly** against them. Stop the old web/worker/bot, set `DATABASE_URL` to that database, then run:

```sh
npm exec -- tsx scripts/baseline-legacy.ts --confirm-legacy-push
npx drizzle-kit migrate
```

The baseline command checks for an untouched legacy schema and refuses an existing journal or partially upgraded database; for customized schemas, inspect and migrate manually instead. The migration preserves historical XTR amounts in legacy columns and keeps their currency, without converting Stars into rubles. Old XTR orders cannot be paid through the new flow. Existing catalog prices become demo RUB prices; custom legacy plans are disabled pending review.

### Referrals and account features

Set `TELEGRAM_BOT_USERNAME` for bot referral links and optionally `TELEGRAM_MINI_APP_SHORT_NAME` for direct Mini App links configured in BotFather. Only new accounts are attributed; signed Telegram `start_param` or a bot `/start` claim is used. Each simulated invitee top-up credits 25% to the referrer, rounded down to kopecks, atomically with the top-up. Referral rewards are demo-only and cannot be withdrawn. Partner applications are stored for manual review; no admin interface or automated approval exists. Email is stored **unverified** and notifications preferences are saved only: email confirmation and delivery are not implemented. Support contacts are optional environment settings. Legal text is intentionally marked unpublished.

## Demo flow

1. Open the app inside Telegram (bot button or menu button) to sign in via verified `initData`, or open it in a non-production Next.js runtime in a normal browser, where a server-issued demo session is created automatically.
2. Open **Баланс** and simulate a Platega or Rolly Pay top-up (minimum 100 ₽), or redeem demo promo `WELCOME100` once. Then choose a tariff. The API accepts the plan code only; amount and duration come from the database catalog.
3. On the confirmation screen choose one explicit simulator outcome:
   - **Оплата успешна** — debits the demo RUB balance and queues one provisioning job.
   - **Оплата отменена** — cancels the pending order without creating a payment.
   - **Сбой выдачи доступа** — records payment and entitlement, then marks provisioning as support-required. Retry uses the same order and grant.
   - **Несовпадение суммы** — returns a payment mismatch and does not grant access.
4. The successful demo job creates a stable personal subscription URL. Copying it is supported; the endpoint intentionally returns a comment-only demo response, not an importable proxy node.
5. Renewals extend from `max(now, current expiry)` in exact 24-hour days and keep the URL stable. The subscription page also has a clearly labeled local-only expiry simulator.

Platega and Rolly Pay are **simulated**, not integrated: no payment, callback, card storage, withdrawal or real money movement occurs. Demo top-ups, promos and purchases are disabled in production.

## Commands

```sh
# Apply checked-in migrations to a new or previously migrated database
npx drizzle-kit migrate

# Regenerate checked-in SQL migration artifacts after schema edits
npx drizzle-kit generate --name nightlink_demo

# Seed catalog and unconfigured health placeholders
npm exec -- tsx scripts/seed.ts

# Domain invariants (exact periods, renewal base, expiry boundary, order transitions)
npm exec -- tsx --test tests/domain.test.ts

# Durable demo worker
npm exec -- tsx scripts/worker.ts

# Telegram bot (long polling; exits cleanly without TELEGRAM_BOT_TOKEN)
npm run bot

# Domain + initData verification tests
npm test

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
| GET | `/api/config` | Demo flags, Telegram auth flag, and separate health states |
| GET | `/api/balance` | Own balance and transaction history |
| POST | `/api/balance/topup` | Idempotent demo top-up via simulated Platega / Rolly Pay |
| POST | `/api/balance/promo` | Redeem a demo promo once per user |
| GET | `/api/referrals` | Referral links, invitees and demo commission |
| POST | `/api/referrals/partner` | Save a partner application |
| GET / PUT | `/api/profile` | Read profile and save unverified email / notification preferences |
| GET | `/api/plans` | Server-owned RUB plan catalog (amounts in kopecks) |
| POST | `/api/auth/telegram` | Verify Telegram Mini App `initData` and issue the session cookie |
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

- `DEMO_AUTH_ENABLED=true` is valid only outside production. If it is explicitly true when `NODE_ENV=production`, the server throws during initialization. In production the only login path is `POST /api/auth/telegram`, which verifies the Telegram `initData` HMAC with `TELEGRAM_BOT_TOKEN`, rejects stale `auth_date` (24 h), and rate-limits attempts; the session cookie itself is random with only its SHA-256 hash stored.
- Production must set `SUBSCRIPTION_TOKEN_ENCRYPTION_KEY` to a dedicated 32-byte secret and `NIGHTLINK_PUBLIC_URL` to the HTTPS public origin. Do not commit either value.
- The raw subscription token is not logged or stored in plaintext. The public endpoint stores/compares only the token hash; encrypted storage exists only for authenticated re-delivery.
- The public subscription body is `Cache-Control: no-store`; profile access is a bearer secret. Do not put it in diagnostics or analytics.
- The current rate limiter is process-local and suitable only for this single-process demo. Use a shared durable limiter before a horizontally scaled public deployment.

## Architecture note

The repository is a Next.js/Drizzle starter extended in place rather than replaced with a parallel FastAPI/Vite application. The web API is in `src/app/api`, schema in `src/db/schema.ts`, initData verification and Bot API client in `src/lib/telegram.ts`, session management in `src/lib/session.ts`, worker logic in `src/lib/provisioning.ts`, runnable worker in `scripts/worker.ts`, and the long-polling bot in `scripts/bot.ts`. Live Platega/Rolly Pay integration, webhook-mode bot operation, and a staging gateway integration are still not implemented.

## Verification

Optional integration test: run a development server with a **disposable** PostgreSQL database and set `NIGHTLINK_TEST_URL` and `NIGHTLINK_TEST_DATABASE_URL` when running `npm test`. It creates users and tests concurrent debits, idempotent top-ups, demo commission and promos.

The automated tests cover exact 24-hour plan lengths, renewal from the later of now/current expiry, inclusive expiry, explicit order transition rules, and Telegram `initData` signature verification (valid, tampered, wrong token, stale, malformed). Run them with the command above. The route/database flows, including a full order placed through a Telegram-verified session, were exercised against a local PostgreSQL; the bot's graceful paths (missing token, unreachable Telegram API) were verified. No real Happ client import, VPN egress, ingress reachability, existing-connection teardown, Telegram payment, live bot notification delivery against `api.telegram.org`, or staging gateway test has been performed; see [limitations](docs/LIMITATIONS.md).

### Admin upstream store

Set `ADMIN_TELEGRAM_IDS` and a dedicated `UPSTREAM_ENCRYPTION_KEY` as described in [the runbook](docs/OPERATOR_RUNBOOK.md). Only verified Telegram admins see the entry under Profile. Links are encrypted and never returned; source validation does not test connectivity, and nothing is sent to a gateway yet. Only authorized commercially usable upstream links may be added.

### Branding and loader

The supplied image is used as the app icon and in the Mini App header; `public/brand/logo-horizontal.png` is available for other placements. No 12-frame Homer animation was supplied, so the application uses its existing CSS spinner fallback with reduced-motion support.
