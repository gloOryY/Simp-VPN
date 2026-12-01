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
- Platega and Rolly Pay are labels in a simulator, not live integrations: there are no provider checkout requests, verified webhooks, card vault, real charges, refunds, withdrawals, or reconciliation. Top-ups, promos and balance purchases are disabled in production.
- The catalog values 299 / 499 / 699 ₽ are local demonstration values, not approved commercial pricing. Referral commissions are simulated and cannot be withdrawn.
- Partner applications are saved for manual review; no operator UI is provided. Email is unverified, notification preferences are stored but scheduled notifications are not delivered. Legal documents and support contacts must be supplied by the operator.
- `demoGateway` is an in-memory-behavior simulation expressed through durable database records; it sends no network traffic and creates no actual VPN credential. No Moscow ingress, upstream exit, or real network topology is configured.
- Ingress reachability and ingress-to-upstream health are separate fields but both remain `unconfigured`; neither has been probed. There are no LTE, carrier, or restricted-network availability claims.
- `/sub/{token}` is a comment-only, no-store demo response. Happ's subscription formatting, `profile-title`, `announce`, `subscription-userinfo`, update behavior, and real-client import were not verified; the demo link must not be marketed as an importable working profile.
- No upstream/provider credentials or provider subscription URL are present. No raw third-party configuration is copied or exposed.
- Existing-connection teardown, immediate revoke, and a grace period cannot be evaluated because there is no live gateway. Expiry in the demo changes simulated state only.
- The polling worker is provided, but there is no production-grade scheduler/lease monitoring, shared rate limiter, cross-region lock service, operator reconciliation console, or tested crash-injection suite yet.
- No Telegram account farms, scraping, or upstream bot automation are part of this project.

## Production rule

Do not enable customer sales or claim VPN connectivity until a documented management adapter, approved upstream, verified Happ format, production Telegram auth/payment path, independent ingress/upstream health checks, expiry revocation tests, real-client validation, and operator procedures have all been completed.

## Staging admin preparation

The upstream admin is an isolated credential store; parsing checks a conservative subset of URI syntax only and does not establish that an upstream is reachable, safe, licensed or compatible with any gateway. Stored sources are not applied to the demo adapter. AES-GCM encryption depends on a separately managed `UPSTREAM_ENCRYPTION_KEY`; loss of that key prevents recovery. An operator must configure trusted proxy headers and HTTPS for admin writes. There is no live gateway, health probe or production deployment validation in this increment.

The simulated gateway now requires `GATEWAY_ADAPTER=demo` and a non-production `NODE_ENV`. When absent, simulated ensure/revoke and demo subscription delivery fail closed; no real adapter exists yet. Existing queued demo jobs must not be reused as real paid orders. Production deployment remains blocked on an implemented and tested real gateway and payment provider.

Official Platega callback documentation describes `X-MerchantId` and `X-Secret`, not a body signature: https://docs.platega.io/callback-%D0%BE%D0%B1-%D0%B8%D0%B7%D0%BC%D0%B5%D0%BD%D0%B5%D0%BD%D0%B8%D0%B8-%D1%81%D1%82%D0%B0%D1%82%D1%83%D1%81%D0%B0-%D1%82%D1%80%D0%B0%D0%BD%D0%B7%D0%B0%D0%BA%D1%86%D0%B8%D0%B8-29209725e0 . A signed-webhook requirement is therefore not satisfied by that documented mechanism. No production payment integration is provided.

## Demo roulette

Roulette prizes and discounts only operate when both local demo auth and the demo gateway are enabled; it is disabled in production. A spin is limited per user to one per rolling 24 hours and is serialized in PostgreSQL, but demo identities can be reset or multiplied: this is not production anti-fraud. Awards are test balance only. Discounts apply to demo orders, expire after ten hours, do not stack, and expired discounted pending orders must be recreated. Odds are published in the UI. Real-money promotions require legal review, durable abuse prevention, and payment integration first.

## Bot campaigns and discount codes

Campaigns use private Telegram IDs, admin-only draft/confirmation, a database queue and opt-out checks at send time. Telegram can refuse unreachable or blocked chats. `429` is retried; unknown network outcomes and process crashes are deliberately not retried automatically, so delivery can be uncertain. Albums and protected-message copies are not supported. Review opt-in/consent, retention, anti-spam and real Telegram delivery before production; broadcasts are not a proof of legal consent. Discount promo codes are demo-only, apply until their creation-based expiry, are per-user and capped under a database lock, and are not production-ready against throwaway identities. Real payments remain unimplemented.

## HTTPS subscription import (experimental)

Admin-only HTTPS imports are stored encrypted and refreshed by the worker. Each redirect and DNS resolution is checked and connections pinned to validated public addresses; the download is size- and time-limited. This is defense in depth, not a substitute for network egress controls. Only TCP/443 is allowed. Plain or base64 lists are supported for the conservative protocols accepted by `parseUpstream`; JSON, unsupported variants, encrypted subscription envelopes and client-specific HWID challenges are not supported. No imported source is applied to a gateway or issued to any user. The last successful snapshot is retained after errors and must not be treated as live. See `docs/PROVIDER_TESTS.md` for unverified provider/device behavior.

A gateway interface and demo-only no-op extension exist, but there is no live adapter or provisioning integration for real renewals; nothing here enforces revocation on an actual network. Passthrough is explicitly opt-in, non-production, and limited to an active demo subscription belonging to an allowlisted Telegram administrator; it is unavailable to paying customers. It sends raw provider credentials to whoever possesses that admin test URL, and cannot revoke credentials once copied. `/sub/{token}` remains fail-closed outside demo; no real gateway profile exists. Happ documents `profile-title`, `announce`, `subscription-userinfo` and `profile-update-interval` (https://www.happ.su/main/dev-docs/app-management); the test-only body parameters and profile have not been device-verified. No real sales should be enabled until the gateway, individual expiry, connection teardown and complete client path have been implemented and tested. Provider secrets can leak via passthrough even after a URL expires; do not use it as a revocable paid solution.
