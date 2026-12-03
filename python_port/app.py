"""Experimental H1Cloud web entrypoint.

Platega checkout, status polling and callbacks are real when configured
(PLATEGA_* settings); VPN provisioning stays demo/manual.
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import os
import secrets
from contextlib import asynccontextmanager, closing, suppress
import sqlite3
import time
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from fastapi import FastAPI, Request
from fastapi.responses import HTMLResponse, JSONResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles

from python_port.telegram_auth import verify_init_data

COOKIE = "nightlink_session"
SESSION_SECONDS = 30 * 86400
HEALTH = {
    "ingress": {"state": "unconfigured", "note": "Панель управления: требуется настройка"},
    "upstream": {"state": "unconfigured", "note": "VPN-сеть: требуется настройка и проверка"},
}
# Public documents and support contact required by the payment provider review.
# The documents are hosted by the service itself (always available to users)
# with the project's actual data, prices and current date.
PRIVACY_URL = "/docs/privacy"
TERMS_URL = "/docs/terms"
DEFAULT_SUPPORT_EMAIL = "qwertyresgs@tutamail.com"
PLAN_LOCATIONS = "Германия, Нидерланды, Финляндия, Россия"


@dataclass(frozen=True)
class Settings:
    public_origin: str
    database_path: Path
    static_path: Path
    bot_token: str = ""
    local_insecure: bool = False
    bot_enabled: bool = False
    demo_enabled: bool = False
    admin_ids: frozenset[str] = frozenset()
    fulfillment_ids: frozenset[str] = frozenset()
    bot_username: str = ""
    mini_app_short_name: str = ""
    support_email: str = DEFAULT_SUPPORT_EMAIL
    roulette_enabled: bool = False
    demo_scenarios: bool = False
    platega_enabled: bool = False
    platega_merchant_id: str = ""
    platega_secret: str = ""
    platega_base_url: str = "https://app.platega.io"
    rolly_enabled: bool = False
    rolly_api_key: str = ""
    rolly_signing_secret: str = ""
    rolly_base_url: str = "https://rollypay.io"
    review_code: str = "PlaVER"

    def validate(self) -> None:
        parts = urlsplit(self.public_origin)
        if (parts.scheme not in ({"http", "https"} if self.local_insecure else {"https"})
                or not parts.hostname or parts.username or parts.password or parts.path not in ("", "/")
                or parts.query or parts.fragment or self.public_origin.endswith("/")):
            raise ValueError("H1_PUBLIC_ORIGIN must be an HTTPS origin without a path or trailing slash")
        if self.local_insecure and parts.hostname not in ("127.0.0.1", "localhost", "testserver"):
            raise ValueError("insecure mode is restricted to loopback/test hosts")
        if any(not x.isascii() or not x.isdigit() or x.startswith("0") for x in self.admin_ids):
            raise ValueError("admin IDs must be positive ASCII Telegram IDs")
        if any(not x.isascii() or not x.isdigit() or x.startswith("0") for x in self.fulfillment_ids):
            raise ValueError("fulfillment IDs must be positive ASCII Telegram IDs")
        if self.demo_enabled and not self.local_insecure and not self.admin_ids:
            raise ValueError("remote demo requires explicitly configured Telegram admins")
        if self.bot_enabled and (not self.bot_token or parts.scheme != "https"):
            raise ValueError("enabled bot requires TELEGRAM_BOT_TOKEN and an HTTPS origin")
        if self.database_path.resolve().is_relative_to(self.static_path.resolve()):
            raise ValueError("database must not be inside the public static directory")
        if self.platega_enabled and (not self.platega_merchant_id or not self.platega_secret):
            raise ValueError("PLATEGA_ENABLED=true requires PLATEGA_MERCHANT_ID and PLATEGA_SECRET")
        if self.rolly_enabled and (not self.rolly_api_key or not self.rolly_signing_secret):
            raise ValueError("ROLLYPAY_ENABLED=true requires ROLLYPAY_API_KEY and ROLLYPAY_SIGNING_SECRET")
        parts = urlsplit(self.platega_base_url)
        if parts.scheme not in ("http", "https") or not parts.hostname:
            raise ValueError("PLATEGA_BASE_URL must be an absolute HTTP(S) URL")
        parts = urlsplit(self.rolly_base_url)
        if parts.scheme not in ("http", "https") or not parts.hostname:
            raise ValueError("ROLLYPAY_BASE_URL must be an absolute HTTP(S) URL")

    @property
    def fulfillment_targets(self) -> frozenset[str]:
        """Recipients of paid-order notifications; fulfillment IDs override admins."""
        return self.fulfillment_ids or self.admin_ids


def connect(path: Path) -> sqlite3.Connection:
    conn = sqlite3.connect(path, timeout=5)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys=ON")
    conn.execute("PRAGMA busy_timeout=5000")
    return conn


def initialize(path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    # Create private from the outset, including during initial schema creation.
    try:
        descriptor = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    except FileExistsError:
        pass
    else:
        os.close(descriptor)
    os.chmod(path, 0o600)
    with closing(connect(path)) as conn, conn:
        conn.executescript("""
        CREATE TABLE IF NOT EXISTS users (
          telegram_id TEXT PRIMARY KEY, display_name TEXT NOT NULL,
          username TEXT, created_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS sessions (
          token_hash TEXT PRIMARY KEY, telegram_id TEXT NOT NULL REFERENCES users(telegram_id),
          expires_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS sessions_expiry_idx ON sessions(expires_at);
        CREATE TABLE IF NOT EXISTS auth_rate_limits (
          source_hash TEXT NOT NULL, window INTEGER NOT NULL, count INTEGER NOT NULL,
          PRIMARY KEY(source_hash,window)
        );
        CREATE TABLE IF NOT EXISTS audit_events (
          id TEXT PRIMARY KEY, actor TEXT NOT NULL, event TEXT NOT NULL,
          reference TEXT, created_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS profiles (
          user_id TEXT PRIMARY KEY REFERENCES users(telegram_id), email TEXT, settings TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS demo_transactions (
          id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(telegram_id),
          amount INTEGER NOT NULL, description TEXT NOT NULL, reference TEXT NOT NULL UNIQUE,
          provider TEXT NOT NULL, created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS demo_transactions_user_idx ON demo_transactions(user_id,created_at);
        CREATE TABLE IF NOT EXISTS demo_promo_codes (
          code TEXT PRIMARY KEY, percent INTEGER NOT NULL CHECK(percent BETWEEN 1 AND 99),
          max_uses INTEGER NOT NULL CHECK(max_uses > 0), used_count INTEGER NOT NULL DEFAULT 0,
          expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL,
          created_by TEXT NOT NULL REFERENCES users(telegram_id)
        );
        CREATE TABLE IF NOT EXISTS demo_promo_redemptions (
          code TEXT NOT NULL REFERENCES demo_promo_codes(code), user_id TEXT NOT NULL REFERENCES users(telegram_id),
          created_at INTEGER NOT NULL, PRIMARY KEY(code,user_id)
        );
        CREATE TABLE IF NOT EXISTS demo_welcome_redemptions (
          user_id TEXT PRIMARY KEY REFERENCES users(telegram_id), created_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS demo_spins (
          id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(telegram_id),
          kind TEXT NOT NULL, value INTEGER NOT NULL, created_at INTEGER NOT NULL,
          discount_expires_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS demo_spins_user_idx ON demo_spins(user_id,created_at);
        CREATE TABLE IF NOT EXISTS referral_codes (
          user_id TEXT PRIMARY KEY REFERENCES users(telegram_id), code TEXT NOT NULL UNIQUE
        );
        CREATE TABLE IF NOT EXISTS referrals (
          invitee TEXT PRIMARY KEY REFERENCES users(telegram_id),
          referrer TEXT NOT NULL REFERENCES users(telegram_id), created_at INTEGER NOT NULL,
          CHECK(invitee<>referrer)
        );
        CREATE TABLE IF NOT EXISTS referral_claims (
          telegram_id TEXT PRIMARY KEY, code TEXT NOT NULL, created_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS partner_applications (
          user_id TEXT PRIMARY KEY REFERENCES users(telegram_id), channel TEXT,
          description TEXT NOT NULL, created_at INTEGER NOT NULL, status TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS demo_orders (
          id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(telegram_id), reference TEXT NOT NULL UNIQUE,
          plan_code TEXT NOT NULL, plan_title TEXT NOT NULL, duration_days INTEGER NOT NULL,
          price INTEGER NOT NULL CHECK(price>=0), discount_percent INTEGER NOT NULL,
          discount_expires_at INTEGER, request_key TEXT, status TEXT NOT NULL,
          created_at INTEGER NOT NULL, paid_at INTEGER, completed_at INTEGER, UNIQUE(user_id,request_key)
        );
        CREATE INDEX IF NOT EXISTS demo_orders_user_idx ON demo_orders(user_id,created_at);
        CREATE TABLE IF NOT EXISTS demo_entitlements (
          user_id TEXT PRIMARY KEY REFERENCES users(telegram_id), plan_title TEXT NOT NULL,
          duration_days INTEGER NOT NULL, starts_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
          status TEXT NOT NULL, token_version INTEGER NOT NULL DEFAULT 0, token_hash TEXT UNIQUE
        );
        CREATE TABLE IF NOT EXISTS demo_grants (
          order_id TEXT PRIMARY KEY REFERENCES demo_orders(id), user_id TEXT NOT NULL REFERENCES users(telegram_id),
          starts_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS demo_metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS plan_inventory (
          plan_code TEXT PRIMARY KEY, available INTEGER NOT NULL CHECK(available >= 0)
        );
        CREATE TABLE IF NOT EXISTS inventory_commands (
          chat_id TEXT NOT NULL, message_id INTEGER NOT NULL, quantity INTEGER NOT NULL,
          created_at INTEGER NOT NULL, PRIMARY KEY(chat_id, message_id)
        );
        CREATE TABLE IF NOT EXISTS bot_chats (
          telegram_id TEXT PRIMARY KEY, ads_enabled INTEGER NOT NULL DEFAULT 1,
          reminders_enabled INTEGER NOT NULL DEFAULT 1, blocked INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS bot_drafts (
          admin_id TEXT PRIMARY KEY, source_chat TEXT NOT NULL, source_message INTEGER, created_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS bot_broadcasts (
          id TEXT PRIMARY KEY, admin_id TEXT NOT NULL, source_chat TEXT NOT NULL,
          source_message INTEGER NOT NULL, created_at INTEGER NOT NULL, UNIQUE(source_chat,source_message)
        );
        CREATE TABLE IF NOT EXISTS bot_deliveries (
          id TEXT PRIMARY KEY, delivery_key TEXT NOT NULL UNIQUE, telegram_id TEXT NOT NULL,
          kind TEXT NOT NULL, spin_id TEXT, broadcast_id TEXT, available_at INTEGER NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending', last_error TEXT, finished_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS bot_deliveries_due_idx ON bot_deliveries(status,available_at);
        CREATE TABLE IF NOT EXISTS payments (
          transaction_id TEXT PRIMARY KEY,
          kind TEXT NOT NULL CHECK(kind IN ('topup','order')),
          user_id TEXT NOT NULL,
          reference TEXT NOT NULL UNIQUE,
          order_id TEXT,
          email TEXT NOT NULL,
          amount_kopecks INTEGER NOT NULL CHECK(amount_kopecks > 0),
          redirect TEXT,
          status TEXT NOT NULL DEFAULT 'pending'
            CHECK(status IN ('pending','confirmed','canceled','chargebacked','amount_mismatch','partially_refunded','disputed')),
          processed_at INTEGER,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS payments_user_idx ON payments(user_id,created_at);
        CREATE INDEX IF NOT EXISTS payments_order_idx ON payments(order_id);
        """)
    # SQLite and session hashes are private data, never public static assets.
    os.chmod(path, 0o600)


def error(status: int, code: str, message: str) -> JSONResponse:
    return JSONResponse({"error": {"code": code, "message": message}}, status_code=status,
                        headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"})


async def limited_json(request: Request) -> dict | None:
    if request.headers.get("content-type", "").split(";")[0].strip().lower() != "application/json":
        return None
    chunks = bytearray()
    async for chunk in request.stream():
        chunks.extend(chunk)
        if len(chunks) > 16_384:
            return None
    try:
        data = json.loads(chunks)
        return data if isinstance(data, dict) else None
    except (ValueError, UnicodeError):
        return None


def create_app(settings: Settings) -> FastAPI:
    settings.validate()
    initialize(settings.database_path)

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        tasks = []
        if settings.bot_enabled:
            from python_port.bot import run_bot
            from python_port.bot_delivery import run_deliveries
            tasks = [asyncio.create_task(run_bot(settings)), asyncio.create_task(run_deliveries(settings))]
        try:
            yield
        finally:
            for task in tasks: task.cancel()
            for task in tasks:
                with suppress(asyncio.CancelledError):
                    await task

    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)

    @app.middleware("http")
    async def security(request: Request, call_next):
        # Provider callbacks are server-to-server: they carry no browser Origin.
        webhook_paths = ("/api/platega/webhook", "/api/rolly/webhook")
        if (request.method not in ("GET", "HEAD", "OPTIONS") and request.url.path not in webhook_paths
                and request.headers.get("origin") != settings.public_origin):
            return error(403, "origin_forbidden", "Недопустимый источник запроса.")
        response = await call_next(request)
        response.headers["X-Content-Type-Options"] = "nosniff"
        if request.url.path.startswith(("/api/", "/sub/")):
            response.headers["Cache-Control"] = "no-store, private"
        # Demo/preview auto-login: when the local demo is enabled there is no
        # Telegram context in the browser, so the Telegram-auth handshake never
        # completes and the tabs would sit forever on the "Выполняем вход"
        # loading screen. Issue a demo session cookie automatically so the
        # balance/referrals/profile tabs render their content right away — the
        # user is already "inside" the app and needs no separate login.
        if (settings.demo_enabled and settings.local_insecure
                and request.method in ("GET", "HEAD")
                and request.url.path == "/"
                and not current_user(request)):
            demo = create_demo_session(settings)
            if demo:
                response.set_cookie(COOKIE, demo, max_age=SESSION_SECONDS,
                                    httponly=True, secure=False, samesite="lax", path="/")
        return response

    def current_user(request: Request):
        token = request.cookies.get(COOKIE, "")
        if len(token) != 43 or any(c not in "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-" for c in token):
            return None
        digest = hashlib.sha256(token.encode()).hexdigest()
        with closing(connect(settings.database_path)) as conn:
            return conn.execute("SELECT u.* FROM sessions s JOIN users u ON u.telegram_id=s.telegram_id WHERE s.token_hash=? AND s.expires_at>?", (digest, int(time.time()))).fetchone()

    def create_demo_session(settings):
        # Create (or return an existing) demo login session, mirroring the
        # manual /api/demo/session handler but usable from middleware for an
        # automatic cookie so the tabs open without any login step in demo mode.
        raw, uid, now = secrets.token_urlsafe(32), "demo-" + secrets.token_hex(16), int(time.time())
        with closing(connect(settings.database_path)) as conn, conn:
            conn.execute("INSERT INTO users(telegram_id,display_name,created_at) VALUES(?,?,?) ON CONFLICT(telegram_id) DO NOTHING", (uid, "Пользователь", now))
            conn.execute("DELETE FROM sessions WHERE expires_at<=?", (now,))
            conn.execute("INSERT INTO sessions(token_hash,telegram_id,expires_at) VALUES(?,?,?)", (hashlib.sha256(raw.encode()).hexdigest(), uid, now + SESSION_SECONDS))
        return raw

    @app.get("/api/config")
    async def config(request: Request):
        from python_port.platega import TOPUP_MAX_KOPECKS, TOPUP_MIN_KOPECKS
        # Payment availability: Platega is the default provider; Rolly Pay is
        # the fallback when Platega is not configured. The user never sees which
        # service is used — the UI only shows a single "Оплатить" button.
        payment_enabled = bool(settings.platega_enabled or settings.rolly_enabled)
        # Local demo auth is a development-only login path.
        demo_auth = bool(settings.demo_enabled and settings.local_insecure)
        return {"product": "Simpsons VPN", "environment": "production",
                "telegramAuthEnabled": bool(settings.bot_token),
                "miniAppUrl": settings.public_origin if settings.bot_token else None,
                "liveConnectivity": False, "supportTelegramUrl": None,
                "supportEmail": settings.support_email or None,
                "privacyUrl": PRIVACY_URL, "termsUrl": TERMS_URL,
                "paymentEnabled": payment_enabled,
                # Backwards-compatible flags for the pre-built frontend bundle.
                # In production these resolve to the real-payment state: the
                # platega branch drives the single "Оплатить" flow, and the demo
                # flags stay false so no demo copy is shown to users.
                "demoAuthEnabled": demo_auth,
                "demoPaymentsEnabled": demo_auth,
                "plategaEnabled": payment_enabled,
                "demoScenariosEnabled": bool(settings.demo_enabled),
                "topupMinKopecks": TOPUP_MIN_KOPECKS, "topupMaxKopecks": TOPUP_MAX_KOPECKS,
                "reviewCode": settings.review_code or None,
                "rouletteEnabled": settings.roulette_enabled,
                "health": HEALTH}

    @app.get("/docs/terms")
    async def docs_terms():
        # Hosted by the service itself: always available to users (bank review).
        from python_port.docs import terms_html
        return HTMLResponse(terms_html(), headers={"Cache-Control": "no-store"})

    @app.get("/docs/privacy")
    async def docs_privacy():
        from python_port.docs import privacy_html
        return HTMLResponse(privacy_html(), headers={"Cache-Control": "no-store"})

    @app.get("/api/health")
    async def health():
        return {"status": "partial", "vpn": "unconfigured"}

    @app.get("/api/plans")
    async def plans(request: Request):
        discount = None
        user = current_user(request)
        # Discounts apply in production payment mode (any authenticated user) and
        # in the explicit local demo mode.
        if user and (settings.platega_enabled or settings.rolly_enabled
                     or (settings.demo_enabled and (settings.local_insecure or user["telegram_id"] in settings.admin_ids))):
            from python_port.features import active_discount
            with closing(connect(settings.database_path)) as conn:
                discount = active_discount(conn, user["telegram_id"], int(time.time()))
        from python_port.orders import PLANS, LIFETIME_CODE, LIFETIME_PRICE
        with closing(connect(settings.database_path)) as conn:
            inventory = conn.execute("SELECT available FROM plan_inventory WHERE plan_code=?", (LIFETIME_CODE,)).fetchone()
        available = inventory["available"] if inventory else 0
        plans = [{"id": f"demo-{days}", "code": code, "title": title, "durationDays": days,
                  "originalPriceKopecks": price,
                  "priceKopecks": price * (100 - discount["percent"]) // 100 if discount else price,
                  "description": f"Подписка на {days} дней",
                  "devices": "1 устройство", "traffic": "Безлимит", "locations": PLAN_LOCATIONS,
                  "delivery": "Доступ выдаётся автоматически после подтверждения оплаты"}
                 for code, (title, days, price) in PLANS.items()]
        if available > 0:
            plans.append({"id": "lifetime", "code": LIFETIME_CODE, "title": "Навсегда", "durationDays": None,
                          "originalPriceKopecks": LIFETIME_PRICE,
                          "priceKopecks": LIFETIME_PRICE * (100 - discount["percent"]) // 100 if discount else LIFETIME_PRICE,
                          "available": available, "manualFulfillment": True,
                          "description": "Подписка без ограничения по времени",
                          "devices": "Без ограничений", "traffic": "Безлимит", "locations": PLAN_LOCATIONS,
                          "delivery": "Доступ выдаётся вручную после подтверждения оплаты"})
        return {"currency": "RUB", "discount": discount, "plans": plans}

    @app.post("/api/auth/telegram")
    async def login(request: Request):
        if not settings.bot_token:
            return error(503, "telegram_auth_disabled", "Telegram-вход не настроен.")
        # Never trust browser-supplied forwarding headers. A reverse proxy may
        # make many clients share one limit; configure a trusted edge separately.
        from python_port.features import transaction
        source = request.client.host if request.client else "unknown"
        source_hash = hashlib.sha256(source.encode()).hexdigest()
        window = int(time.time()) // 60
        with transaction(settings.database_path) as db:
            db.execute("DELETE FROM auth_rate_limits WHERE window<?", (window - 2,))
            db.execute("INSERT INTO auth_rate_limits VALUES(?,?,1) ON CONFLICT(source_hash,window) DO UPDATE SET count=count+1", (source_hash,window))
            attempts = db.execute("SELECT count FROM auth_rate_limits WHERE source_hash=? AND window=?", (source_hash,window)).fetchone()[0]
        if attempts > 30:
            return error(429, "rate_limited", "Слишком много попыток входа. Попробуйте позже.")
        body = await limited_json(request)
        if not body or not isinstance(body.get("initData"), str):
            return error(400, "init_data_missing", "Не переданы данные авторизации Telegram.")
        try:
            user = verify_init_data(body["initData"], settings.bot_token, now=int(time.time()), max_age_seconds=3600)
        except ValueError:
            return error(401, "init_data_invalid", "Подпись Telegram не прошла проверку.")
        telegram_id = str(user.id)
        display_name = " ".join(filter(None, (user.first_name, user.last_name)))[:200]
        raw = secrets.token_urlsafe(32)
        digest = hashlib.sha256(raw.encode()).hexdigest()
        now = int(time.time())
        try:
            with closing(connect(settings.database_path)) as conn, conn:
                # Serialize first login and consume a claim only for a newly created user.
                conn.execute("BEGIN IMMEDIATE")
                existing = conn.execute("SELECT 1 FROM users WHERE telegram_id=?", (telegram_id,)).fetchone()
                conn.execute("INSERT INTO users(telegram_id,display_name,username,created_at) VALUES(?,?,?,?) ON CONFLICT(telegram_id) DO UPDATE SET display_name=excluded.display_name, username=excluded.username", (telegram_id, display_name, user.username, now))
                if not existing:
                    claim = conn.execute("SELECT code FROM referral_claims WHERE telegram_id=?", (telegram_id,)).fetchone()
                    start = parse_qs(body["initData"]).get("start_param", [""])[0]
                    direct_code = start[3:] if start.startswith("ref") else ""
                    code = claim["code"] if claim else direct_code
                    referrer = conn.execute("SELECT user_id FROM referral_codes WHERE code=?", (code,)).fetchone()
                    if referrer and referrer["user_id"] != telegram_id:
                        conn.execute("INSERT INTO referrals(invitee,referrer,created_at) VALUES(?,?,?)", (telegram_id, referrer["user_id"], now))
                    conn.execute("DELETE FROM referral_claims WHERE telegram_id=?", (telegram_id,))
                conn.execute("INSERT OR IGNORE INTO bot_chats(telegram_id,created_at,updated_at) VALUES(?,?,?)", (telegram_id, now, now))
                conn.execute("DELETE FROM sessions WHERE expires_at<=?", (now,))
                conn.execute("INSERT INTO sessions(token_hash,telegram_id,expires_at) VALUES(?,?,?)", (digest, telegram_id, now + SESSION_SECONDS))
        except sqlite3.Error:
            return error(503, "session_unavailable", "Не удалось создать сессию.")
        response = JSONResponse({"user": {"displayName": display_name}})
        # SameSite=None is required for the web-Telegram iframe: the Mini App
        # runs in a third-party context on web.telegram.org, and a Lax cookie
        # is blocked there, leaving every later request without a session.
        response.set_cookie(COOKIE, raw, max_age=SESSION_SECONDS, httponly=True,
                            secure=not settings.local_insecure,
                            samesite="none" if not settings.local_insecure else "lax", path="/")
        return response

    @app.get("/api/me")
    async def me(request: Request):
        user = current_user(request)
        if not user:
            return error(401, "unauthorized", "Необходимо войти через Telegram.")
        from python_port.features import transaction
        from python_port.orders import snapshot
        with transaction(settings.database_path) as db:
            result = {"user": {"displayName": user["display_name"]},
                      "subscription": snapshot(db, user["telegram_id"], settings.public_origin, int(time.time())),
                      "lastOrder": None, "retryOrder": None}
            for key, filter_sql in (("lastOrder", ""), ("retryOrder", " AND status='provisioning_failed'")):
                row = db.execute("SELECT id,reference,status FROM demo_orders WHERE user_id=? " + filter_sql + " ORDER BY rowid DESC LIMIT 1", (user["telegram_id"],)).fetchone()
                result[key] = dict(row) if row else None
        return result

    @app.get("/api/admin/access")
    async def admin_access(request: Request):
        user = current_user(request)
        if not user:
            return error(401, "authentication_required", "Необходимо войти.")
        return {"admin": user["telegram_id"].isdigit() and user["telegram_id"] in settings.admin_ids}

    from python_port.features import register_features
    from python_port.orders import register_orders
    register_features(app, settings, current_user)
    register_orders(app, settings, current_user)
    # Real payments: Platega is the default provider; if it is not configured the
    # RollyPay fallback handles checkout, status polls and callbacks. Only the
    # active provider registers the /api/orders/{id}/pay and
    # /api/payments/{id} routes so the endpoints never conflict.
    from python_port.platega import register_platega
    from python_port.rolly import register_rolly
    if settings.platega_enabled:
        register_platega(app, settings, current_user)
    elif settings.rolly_enabled:
        register_rolly(app, settings, current_user)

    @app.api_route("/api/{path:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE"])
    async def unavailable(path: str):
        return error(503, "not_implemented", "Функция ещё не перенесена на Python.")

    @app.get("/sub/{token}")
    async def subscription(token: str):
        from python_port.orders import public_profile
        # The subscription profile page is a real product page: available in
        # production payment mode or the explicit demo mode, and fail-closed
        # when the app is not configured at all.
        if not (settings.demo_enabled or settings.platega_enabled or settings.rolly_enabled):
            return error(503, "not_implemented", "Функция ещё не перенесена на Python.")
        with closing(connect(settings.database_path)) as db:
            return public_profile(db,token,int(time.time()))

    @app.get("/", response_class=HTMLResponse)
    async def mini_app(request: Request):
        from python_port.context import build_context
        from python_port.views import (render_admin, render_balance, render_checkout,
                                       render_home, render_info, render_plans, render_profile,
                                       render_referrals, render_result, render_roulette,
                                       render_subscription, render_support)
        params = request.query_params
        view = params.get("view", "tab")
        tab = params.get("tab", "home")
        section = params.get("section", "FAQ")
        flash = params.get("msg", "")
        ctx = build_context(request, settings, tab=tab, view=view, flash=flash, section=section)

        from python_port.webui import page
        if view == "plans":
            body = render_plans(ctx)
        elif view == "checkout":
            body = render_checkout(ctx)
        elif view == "result":
            body = render_result(ctx)
        elif view == "roulette":
            body = render_roulette(ctx)
        elif tab == "subscription":
            body = render_subscription(ctx)
        elif tab == "balance":
            body = render_balance(ctx)
        elif tab == "referrals":
            body = render_referrals(ctx)
        elif tab == "profile":
            body = render_profile(ctx)
        elif tab == "support":
            body = render_support(ctx)
        elif tab == "info":
            body = render_info(ctx, section=section)
        elif tab == "admin":
            body = render_admin(ctx)
        else:
            body = render_home(ctx)
        nav_tab = tab if view == "tab" else "home"
        return HTMLResponse(page(body, view=view, tab=nav_tab, flash=flash))

    app.mount("/", StaticFiles(directory=str(settings.static_path), html=True, check_dir=False), name="static")
    return app
