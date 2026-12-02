# NightLink operator runbook — increment 1

## Scope

This runbook covers only the local demo stack. The current `demoGateway` adapter does not open sockets, configure a VPN server, route packets, or revoke an actual customer connection. Do not use demo state as proof of service availability.

## Start and stop

```sh
docker compose up --build
# In another terminal:
docker compose ps
docker compose logs -f web worker
# Stop the stack (retains the named PostgreSQL volume):
docker compose down
# Remove demo data only when intentionally resetting the sandbox:
docker compose down -v
```

The `migrate` service runs `drizzle-kit migrate` after PostgreSQL becomes healthy. Web and worker wait for the schema step. The `bot` service starts the long-polling Telegram bot; without `TELEGRAM_BOT_TOKEN` it exits cleanly and the rest of the stack is unaffected. The catalog and two unconfigured health records are inserted idempotently by the seed command or the catalog API.

## Telegram bot

```sh
# Token from @BotFather; HTTPS origin Telegram can reach:
#   TELEGRAM_BOT_TOKEN=...
#   NIGHTLINK_PUBLIC_URL=https://your-domain.example
npm run bot
```

The bot registers `/start`, `/app`, `/status`, `/help`, sets the chat menu button to the Mini App, and long-polls `getUpdates`. `/status` reads the caller's subscription only when they have signed in to the Mini App (matched by `users.telegram_id`). Provisioning outcomes push a best-effort message to Telegram users; failures to deliver never affect the outbox. If the process exits with `getMe failed`, the token is wrong or `api.telegram.org` is unreachable.

## Local seed and schema commands

```sh
npx drizzle-kit migrate
npm exec -- tsx scripts/seed.ts
```

For a reviewable migration after a schema change:

```sh
npx drizzle-kit generate --name short_change_name
```

Review generated SQL before deployment. For databases previously created with `drizzle-kit push`, follow the backup and one-time legacy baseline procedure in the README before running migrations.

## Demo support triage

1. Ask for the non-secret order reference shown in the app. Do not ask for a subscription URL, Telegram `initData`, or VPN credential.
2. Check the customer's own order and subscription state in the database. The app's support view exposes only the last order reference/state.
3. For `provisioning_failed`, verify the outbox row and retry through the owner-only UI/API. The demo retry clears only the simulator failure flag and does not create a second payment or entitlement grant.
4. For `expired`, confirm `expires_at` in UTC, the `entitlement_expired` audit event, and the corresponding `revoke_client` outbox idempotency key. A renewal creates a later expiry and stale expiry work must be skipped.
5. Check ingress and upstream independently. Both are `unconfigured` in this increment. Never infer one from the other or mark either healthy manually to imply connectivity.

## Demo reconciliation queries

Use a restricted operator database account in any non-demo environment. These examples are for the local sandbox only:

```sql
select reference, status, price_kopecks_snapshot, currency, created_at, paid_at
from orders order by created_at desc limit 20;

select order_id, provider, provider_charge_id, status, amount_kopecks, currency
from payments order by created_at desc limit 20;

select status, type, attempts, available_at, locked_at, last_error, idempotency_key
from outbox_jobs order by created_at desc limit 30;

select status, starts_at, expires_at, updated_at
from entitlements;

select event_type, reference, details, created_at
from audit_events order by created_at desc limit 50;
```

Do not query or export `subscription_urls.encrypted_token` into support tickets. The token can be re-delivered only by the authenticated owner endpoint and decryption key.

## Rotating a demo URL

The customer may use **Сменить ссылку** after confirmation. The old hash is replaced, so the old URL immediately returns not found. Rotation is audited without writing the new token to audit details. Do not rotate during ordinary renewals.

## Production promotion checklist (not implemented here)

- Configure a Telegram bot and validate signed `initData` server-side, including `auth_date` age, replay controls, and ownership. Keep demo auth disabled.
- Platega checkout is implemented: create transactions via `POST /v2/transaction/process` (mandatory `metadata.user_email`, Telegram-shop fallback `{telegram_id}@telegram.org`), consume provider callbacks at `/api/platega/webhook` (header verification, idempotent, respond `200` within 30 s), and credit balance/orders only after re-reading `GET /transaction/{id}` and verifying `paymentDetails.amount`. Poll `GET /api/payments/{transactionId}` as a callback fallback. Provider per-transaction cap is 10 000 ₽. Rolly Pay remains a simulator. Never enable demo top-ups in production alongside real payments; set `PLATEGA_ENABLED=true` with merchant credentials only after the provider review (documents, support contact, pricing, review code «PlaVER»).
- Select a control panel and verify the owned H1Cloud nodes; see H1CLOUD_SETUP.md.
- Integrate one documented management API; verify idempotent ensure/revoke, per-customer separation, existing-connection behavior, teardown/grace period, and no-refresh expiry revocation.
- Validate the generated subscription format against a pinned Happ version and fixtures on a real client before advertising import support.
- Configure HTTPS, production encryption keys, secure backups, migration review, shared rate limits, least-privilege secrets, alerting, and a real support contact.

## H1Cloud preparation

The legacy source importer and test passthrough were removed. No live gateway adapter is installed. See [H1Cloud setup](H1CLOUD_SETUP.md) for the proposed topology, safe handling of old data and go-live tests. The demo adapter is never a real VPN and is unavailable in production.
