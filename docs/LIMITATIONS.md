# Increment-1 boundaries and limitations

## Verified in source / automated tests

- The Next.js app uses PostgreSQL through Drizzle ORM; schema includes users, plan catalog, order snapshots, payment ledger, current entitlement, unique entitlement grants, gateway desired/observed state, encrypted re-delivery data, outbox, audit events, and separate ingress/upstream health records.
- Demo and Telegram session ownership is cookie-derived; customer APIs do not accept Telegram IDs or owner IDs from the request body. Telegram `initData` is verified server-side (HMAC with `TELEGRAM_BOT_TOKEN`, `auth_date` freshness, timing-safe compare) before a session is issued.
- The long-polling bot implements `/start`, `/app`, `/status`, `/help`, the chat menu button, and best-effort provisioning notifications.
- Order payment simulation is server priced and idempotent by order/charge; each order can grant duration at most once.
- Renewal math uses exact 24-hour days and starts at `max(now, current expiry)`. Renewal does not rotate a subscription URL.
- Expiry jobs re-check the latest entitlement under a per-user advisory lock before changing demo gateway state.
- Subscription tokens are generated with 256 bits of randomness, stored as a SHA-256 lookup hash, and encrypted separately for owner re-delivery.
- Domain tests cover exact period math, renewal base, inclusive expiry, and order transition rules.

## Explicitly not implemented or not verified

- No Python/FastAPI service, aiogram bot, webhook-mode bot operation, or support-payment handler in this increment. Demo auth is not production auth and is disabled in production; production login relies on the implemented Telegram `initData` verification. Bot notifications were verified only for graceful failure (unreachable `api.telegram.org`), not for live delivery.
- Platega is a live integration (checkout, webhook with `X-MerchantId`/`X-Secret`, idempotent processing, status re-read and amount verification); Rolly Pay remains a simulator label only. There is no card vault or card acquiring (planned later), no withdrawals, and no automated refund/reconciliation tooling beyond manual audit records (`payments`, `demo_transactions`, `audit_events`). Top-ups and demo purchases fall back to demo simulation when Platega is disabled. Provider per-transaction cap is enforced: 10 000 ₽ (1 000 000 kopecks) per top-up and order.
- The catalog values 299 / 499 / 699 ₽ are local demonstration values, not approved commercial pricing. Referral commissions are simulated and cannot be withdrawn.
- Partner applications are saved for manual review; no operator UI is provided. Email is unverified, notification preferences are stored but scheduled notifications are not delivered. Legal documents and support contacts must be supplied by the operator.
- `demoGateway` is an in-memory-behavior simulation expressed through durable database records; it sends no network traffic and creates no actual VPN credential. No Moscow ingress, upstream exit, or real network topology is configured.
- Ingress reachability and ingress-to-upstream health are separate fields but both remain `unconfigured`; neither has been probed. There are no LTE, carrier, or restricted-network availability claims.
- `/sub/{token}` is a comment-only, no-store demo response. Happ's subscription formatting, `profile-title`, `announce`, `subscription-userinfo`, update behavior, and real-client import were not verified; the demo link must not be marketed as an importable working profile.
- No upstream/provider credentials are hardcoded or exposed by the application. Legacy database tables may still contain previously imported encrypted credentials; see H1CLOUD_SETUP.md.
- Existing-connection teardown, immediate revoke, and a grace period cannot be evaluated because there is no live gateway. Expiry in the demo changes simulated state only.
- The polling worker is provided, but there is no production-grade scheduler/lease monitoring, shared rate limiter, cross-region lock service, operator reconciliation console, or tested crash-injection suite yet.
- No Telegram account farms, scraping, or upstream bot automation are part of this project.

## Production rule

Do not enable customer sales or claim VPN connectivity until a documented management adapter, verified owned H1Cloud nodes, verified Happ format, production Telegram auth/payment path, independent panel/node health checks, expiry revocation tests, real-client validation, and operator procedures have all been completed.

## H1Cloud preparation

The obsolete import and passthrough code has been removed; legacy database tables remain untouched for non-destructive upgrades. The application does not connect to H1Cloud, create real clients, revoke them, or test nodes. Both status fields remain unconfigured. See [H1Cloud setup](H1CLOUD_SETUP.md).

## Demo roulette

Roulette prizes and discounts only operate when both local demo auth and the demo gateway are enabled; it is disabled in production. A spin is limited per user to one per rolling 24 hours and is serialized in PostgreSQL, but demo identities can be reset or multiplied: this is not production anti-fraud. Awards are test balance only. Discounts apply to demo orders, expire after ten hours, do not stack, and expired discounted pending orders must be recreated. Odds are published in the UI. Real-money promotions require legal review, durable abuse prevention, and payment integration first.

## Bot campaigns and discount codes

Campaigns use private Telegram IDs, admin-only draft/confirmation, a database queue and opt-out checks at send time. Telegram can refuse unreachable or blocked chats. `429` is retried; unknown network outcomes and process crashes are deliberately not retried automatically, so delivery can be uncertain. Albums and protected-message copies are not supported. Review opt-in/consent, retention, anti-spam and real Telegram delivery before production; broadcasts are not a proof of legal consent. Discount promo codes are demo-only, apply until their creation-based expiry, are per-user and capped under a database lock, and are not production-ready against throwaway identities. Real payments remain unimplemented.
