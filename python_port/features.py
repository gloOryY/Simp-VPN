"""SQLite-backed profile and restricted demo features; no real payments/VPN."""
from __future__ import annotations

import hashlib
import json
import re
import secrets
import sqlite3
import time
import uuid
from contextlib import closing, contextmanager
from datetime import datetime, timezone

from fastapi import Request
from fastapi.responses import JSONResponse

from python_port.app import COOKIE, SESSION_SECONDS, connect, error, limited_json

DEFAULT_SETTINGS = {"expiryReminder": True, "expiryDays": 3, "trafficWarning": True,
                    "trafficPercent": 80, "lowBalance": False, "news": True, "promos": True}
PRIZES = [
    {"kind": "empty", "value": 0, "weight": 70000},
    *[{"kind": "discount", "value": v, "weight": w} for v, w in [(1,9000),(3,5000),(5,2500),(10,1000),(15,300),(20,100)]],
    *[{"kind": "cash", "value": v, "weight": w} for v, w in [(1,6000),(2,2800),(3,1400),(4,700),(5,600),(10,300),(15,150),(20,100),(50,40),(100,10)]],
]


def iso(ts: int) -> str:
    return datetime.fromtimestamp(ts, timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


@contextmanager
def transaction(path):
    db = connect(path)
    try:
        db.execute("BEGIN IMMEDIATE")
        yield db
        db.commit()
    except BaseException:
        db.rollback()
        raise
    finally:
        db.close()


def active_discount(db, user_id: str, now: int):
    rows = db.execute("""SELECT percent, expires_at FROM demo_promo_codes p
        JOIN demo_promo_redemptions r ON p.code=r.code
        WHERE r.user_id=? AND p.expires_at>?
        UNION ALL SELECT value AS percent,discount_expires_at AS expires_at FROM demo_spins
        WHERE user_id=? AND kind='discount' AND discount_expires_at>?
        ORDER BY percent DESC,expires_at DESC LIMIT 1""", (user_id, now, user_id, now)).fetchone()
    return {"percent": rows["percent"], "expiresAt": iso(rows["expires_at"])} if rows else None


def spin_status(db, user_id: str, now: int):
    row = db.execute("SELECT kind,value,created_at FROM demo_spins WHERE user_id=? ORDER BY created_at DESC, rowid DESC LIMIT 1", (user_id,)).fetchone()
    return {"last": {"kind": row["kind"], "value": row["value"], "createdAt": iso(row["created_at"])} if row else None,
            "nextAt": iso(row["created_at"] + 86400) if row else None,
            "discount": active_discount(db, user_id, now), "prizes": PRIZES, "demo": True}


def register_features(app, settings, current_user):
    def user_or_error(request):
        user = current_user(request)
        return user, None if user else error(401, "authentication_required", "Необходимо войти.")

    def admin(user):
        return user["telegram_id"].isdigit() and user["telegram_id"] in settings.admin_ids

    def demo_error():
        return error(403, "demo_disabled", "Функция недоступна: требуется локальный режим или права администратора.")

    def payments_enabled():
        # Production payment mode: Platega is the default, RollyPay is the
        # fallback. When either provider is configured, every authenticated
        # user can use the full balance/order functionality.
        return settings.platega_enabled or settings.rolly_enabled

    def demo_access(user):
        return settings.demo_enabled and (settings.local_insecure or user["telegram_id"] in settings.admin_ids)

    def allowed(user):
        # Production payment mode, or the explicit local demo mode.
        return payments_enabled() or demo_access(user)

    @app.post("/api/demo/session")
    async def demo_session(request: Request):
        if not settings.demo_enabled or not settings.local_insecure:
            return demo_error()
        user = current_user(request)
        if user and user["telegram_id"].startswith("demo-"):
            return {"user": {"displayName": user["display_name"]}, "demo": True}
        raw, uid, now = secrets.token_urlsafe(32), "demo-" + secrets.token_hex(16), int(time.time())
        with transaction(settings.database_path) as db:
            db.execute("INSERT INTO users(telegram_id,display_name,created_at) VALUES(?,?,?)", (uid, "Пользователь", now))
            db.execute("INSERT INTO sessions(token_hash,telegram_id,expires_at) VALUES(?,?,?)", (hashlib.sha256(raw.encode()).hexdigest(), uid, now + SESSION_SECONDS))
        response = JSONResponse({"user": {"displayName": "Пользователь"}, "demo": True})
        response.set_cookie(COOKIE, raw, max_age=SESSION_SECONDS, httponly=True, secure=False, samesite="lax", path="/")
        return response

    @app.get("/api/profile")
    async def get_profile(request: Request):
        user, denied = user_or_error(request)
        if denied: return denied
        with closing(connect(settings.database_path)) as db:
            row = db.execute("SELECT email,settings FROM profiles WHERE user_id=?", (user["telegram_id"],)).fetchone()
        return {"profile": {"telegramId": None if user["telegram_id"].startswith("demo-") else user["telegram_id"],
                            "username": user["username"], "displayName": user["display_name"],
                            "email": row["email"] if row else None, "createdAt": iso(user["created_at"]),
                            "notificationSettings": json.loads(row["settings"]) if row else DEFAULT_SETTINGS},
                "notificationCapabilities": {"expiryReminder": True, "lowBalance": True, "promos": True, "trafficWarning": False, "news": False}}

    @app.put("/api/profile")
    async def update_profile(request: Request):
        user, denied = user_or_error(request)
        if denied: return denied
        body = await limited_json(request)
        if not body or not set(body).issubset({"email", "notificationSettings"}):
            return error(400, "invalid_profile", "Некорректные данные.")
        if "email" in body:
            email = body["email"]
            if email is not None and (not isinstance(email, str) or len(email) > 254 or not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", email)):
                return error(400, "invalid_email", "Укажите корректный email.")
        if "notificationSettings" in body:
            prefs = body["notificationSettings"]
            if not isinstance(prefs, dict) or set(prefs) != set(DEFAULT_SETTINGS):
                return error(400, "invalid_settings", "Некорректные настройки.")
            for key, value in prefs.items():
                if key in ("expiryDays", "trafficPercent"):
                    if type(value) is not int or not 1 <= value <= (30 if key == "expiryDays" else 100):
                        return error(400, "invalid_settings", "Некорректные настройки.")
                elif type(value) is not bool:
                    return error(400, "invalid_settings", "Некорректные настройки.")
        with transaction(settings.database_path) as db:
            row = db.execute("SELECT * FROM profiles WHERE user_id=?", (user["telegram_id"],)).fetchone()
            email = body.get("email", row["email"] if row else None)
            prefs = body.get("notificationSettings", json.loads(row["settings"]) if row else DEFAULT_SETTINGS)
            db.execute("INSERT INTO profiles(user_id,email,settings) VALUES(?,?,?) ON CONFLICT(user_id) DO UPDATE SET email=excluded.email,settings=excluded.settings", (user["telegram_id"], email, json.dumps(prefs)))
        return {"ok": True}

    @app.get("/api/balance")
    async def balance(request: Request):
        user, denied = user_or_error(request)
        if denied: return denied
        if not allowed(user): return demo_error()
        with closing(connect(settings.database_path)) as db:
            amount = db.execute("SELECT coalesce(sum(amount),0) FROM demo_transactions WHERE user_id=?", (user["telegram_id"],)).fetchone()[0]
            rows = db.execute("SELECT * FROM demo_transactions WHERE user_id=? ORDER BY created_at DESC, rowid DESC LIMIT 100", (user["telegram_id"],)).fetchall()
        return {"amountKopecks": amount, "transactions": [{"id": x["id"], "description": x["description"], "amountKopecks": x["amount"], "createdAt": iso(x["created_at"]), "status": "succeeded"} for x in rows]}

    @app.post("/api/balance/topup")
    async def topup(request: Request):
        user, denied = user_or_error(request)
        if denied: return denied
        body = await limited_json(request)
        key = request.headers.get("idempotency-key", "")
        if not re.fullmatch(r"[A-Za-z0-9_-]{16,80}", key):
            return error(400, "invalid_idempotency_key", "Некорректный ключ запроса.")
        # Real checkout when a payment provider is configured: Platega by
        # default, RollyPay as the fallback. The user never sees which
        # provider is serving the payment — just the «Pay» button.
        if payments_enabled():
            amount = body.get("amountKopecks") if isinstance(body, dict) else None
            if settings.platega_enabled:
                from python_port.platega import start_topup_payment
                return start_topup_payment(settings, user["telegram_id"], amount, key)
            from python_port.rolly import start_topup_payment
            return start_topup_payment(settings, user["telegram_id"], amount, key)
        if not demo_access(user): return demo_error()
        if not body or type(body.get("amountKopecks")) is not int or not 10000 <= body["amountKopecks"] <= 1000000 or body.get("provider") not in ("platega", "rolly"):
            return error(400, "invalid_topup", "Сумма пополнения — от 100 до 10 000 ₽: лимит провайдера на одну операцию.")
        ref = f"topup:{user['telegram_id']}:{key}"
        with transaction(settings.database_path) as db:
            old = db.execute("SELECT amount,provider FROM demo_transactions WHERE reference=?", (ref,)).fetchone()
            if old:
                if old["amount"] != body["amountKopecks"] or old["provider"] != body["provider"]:
                    return error(409, "idempotency_conflict", "Ключ уже использован с другими параметрами.")
                return {"duplicate": True, "demo": settings.demo_enabled, "reference": ref}
            now = int(time.time())
            tx_id = uuid.uuid4().hex
            db.execute("INSERT INTO demo_transactions VALUES(?,?,?,?,?,?,?)", (tx_id, user["telegram_id"], body["amountKopecks"], "Пополнение баланса", ref, body["provider"], now))
            referral = db.execute("SELECT referrer FROM referrals WHERE invitee=?", (user["telegram_id"],)).fetchone()
            if referral:
                db.execute("INSERT INTO demo_transactions VALUES(?,?,?,?,?,?,?)", (uuid.uuid4().hex,referral["referrer"],body["amountKopecks"]//4,"Реферальное начисление",f"commission:{tx_id}","demo",now))
        return {"duplicate": False, "demo": settings.demo_enabled, "reference": ref}

    @app.get("/api/referrals")
    async def referrals(request: Request):
        user, denied = user_or_error(request)
        if denied: return denied
        uid = user["telegram_id"]
        with transaction(settings.database_path) as db:
            db.execute("INSERT OR IGNORE INTO referral_codes(user_id,code) VALUES(?,?)", (uid,secrets.token_hex(9)))
            row = db.execute("SELECT code FROM referral_codes WHERE user_id=?", (uid,)).fetchone()
            if not row: raise RuntimeError("referral_code_unavailable")
            code = row["code"]
            invited = db.execute("SELECT u.telegram_id,u.display_name,r.created_at FROM referrals r JOIN users u ON u.telegram_id=r.invitee WHERE r.referrer=? ORDER BY r.created_at DESC", (uid,)).fetchall()
            total = db.execute("SELECT coalesce(sum(amount),0) FROM demo_transactions WHERE user_id=? AND reference LIKE 'commission:%'", (uid,)).fetchone()[0] if allowed(user) else 0
            application = db.execute("SELECT status FROM partner_applications WHERE user_id=?", (uid,)).fetchone()
        bot = settings.bot_username
        bot_url = f"https://t.me/{bot}?start=ref{code}" if re.fullmatch(r"[A-Za-z0-9_]{5,32}", bot) else None
        short = settings.mini_app_short_name
        app_url = f"https://t.me/{bot}/{short}?startapp=ref{code}" if bot_url and re.fullmatch(r"[A-Za-z0-9_]{1,64}", short) else None
        return {"code":code,"botUrl":bot_url,"appUrl":app_url,
                "referrals":[{"id":secrets.token_hex(16),"displayName":x["display_name"],"createdAt":iso(x["created_at"])} for x in invited],
                "totalKopecks":total,"partnerStatus":application["status"] if application else None}

    @app.post("/api/referrals/partner")
    async def partner(request: Request):
        user, denied = user_or_error(request)
        if denied: return denied
        body = await limited_json(request)
        description = body.get("description") if body else None
        channel = body.get("channel", "") if body else ""
        if not isinstance(description, str) or len(description.strip()) < 10 or len(description) > 2000 or not isinstance(channel, str) or len(channel) > 300:
            return error(400,"invalid_application","Расскажите о себе и способах привлечения (от 10 до 2000 символов).")
        with transaction(settings.database_path) as db:
            added = db.execute("INSERT OR IGNORE INTO partner_applications VALUES(?,?,?,?,?)", (user["telegram_id"],channel,description.strip(),int(time.time()),"submitted")).rowcount
            if not added: return error(409,"already_submitted","Заявка уже отправлена.")
        return JSONResponse({"status":"submitted"}, status_code=201)

    @app.get("/api/admin/discount-promos")
    async def list_promos(request: Request):
        user, denied = user_or_error(request)
        if denied: return denied
        if not admin(user): return error(403, "admin_required", "Доступ запрещён.")
        if not allowed(user): return demo_error()
        with closing(connect(settings.database_path)) as db:
            rows = db.execute("SELECT * FROM demo_promo_codes ORDER BY created_at DESC,rowid DESC LIMIT 200").fetchall()
        return {"promos": [{"id": x["code"], "code": x["code"], "percent": x["percent"], "maxUses": x["max_uses"], "usedCount": x["used_count"], "expiresAt": iso(x["expires_at"])} for x in rows], "demo": True}

    @app.post("/api/admin/discount-promos")
    async def create_promo(request: Request):
        user, denied = user_or_error(request)
        if denied: return denied
        if not admin(user): return error(403, "admin_required", "Доступ запрещён.")
        if not allowed(user): return demo_error()
        body = await limited_json(request)
        if not body: return error(400, "invalid_promo", "Некорректные данные.")
        code = body.get("code")
        code = code.strip().upper() if isinstance(code, str) else ""
        percent, hours, uses = body.get("percent"), body.get("hours"), body.get("maxUses")
        if (not re.fullmatch(r"[A-Z0-9_-]{3,40}", code) or type(percent) is not int or not 1 <= percent <= 99
                or type(hours) is not int or not 1 <= hours <= 8760 or type(uses) is not int or not 1 <= uses <= 1000000):
            return error(400, "invalid_promo", "Проверьте код, процент, срок и число активаций.")
        if code == "WELCOME100": return error(409, "promo_exists", "Код зарезервирован.")
        now = int(time.time())
        try:
            with transaction(settings.database_path) as db:
                db.execute("INSERT INTO demo_promo_codes(code,percent,max_uses,expires_at,created_at,created_by) VALUES(?,?,?,?,?,?)", (code,percent,uses,now+hours*3600,now,user["telegram_id"]))
                db.execute("INSERT INTO audit_events VALUES(?,?,?,?,?)", (uuid.uuid4().hex,user["telegram_id"],"demo_promo_created",code,now))
        except sqlite3.IntegrityError:
            return error(409, "promo_exists", "Промокод уже существует.")
        return JSONResponse({"promo": {"id":code,"code":code,"percent":percent,"maxUses":uses,"usedCount":0,"expiresAt":iso(now+hours*3600)}, "demo":settings.demo_enabled}, status_code=201)

    @app.post("/api/balance/promo")
    async def redeem_promo(request: Request):
        user, denied = user_or_error(request)
        if denied: return denied
        if not allowed(user): return demo_error()
        body = await limited_json(request)
        raw_code = body.get("code") if body else None
        code = raw_code.strip().upper() if isinstance(raw_code, str) else ""
        if not re.fullmatch(r"[A-Z0-9_-]{3,40}", code): return error(400, "invalid_promo", "Некорректный промокод.")
        now, uid = int(time.time()), user["telegram_id"]
        with transaction(settings.database_path) as db:
            if code == "WELCOME100":
                inserted = db.execute("INSERT OR IGNORE INTO demo_welcome_redemptions VALUES(?,?)", (uid, now)).rowcount
                if not inserted: return error(409, "promo_unavailable", "Промокод уже использован.")
                db.execute("INSERT INTO demo_transactions VALUES(?,?,?,?,?,?,?)", (uuid.uuid4().hex,uid,10000,"Промокод WELCOME100",f"welcome:{uid}","demo",now))
                return {"ok": True, "demo": settings.demo_enabled}
            promo = db.execute("SELECT * FROM demo_promo_codes WHERE code=?", (code,)).fetchone()
            if not promo or promo["expires_at"] <= now or promo["used_count"] >= promo["max_uses"]:
                return error(409, "promo_unavailable", "Промокод недействителен или закончился.")
            inserted = db.execute("INSERT OR IGNORE INTO demo_promo_redemptions VALUES(?,?,?)", (code,uid,now)).rowcount
            if not inserted: return error(409, "promo_unavailable", "Промокод уже использован.")
            db.execute("UPDATE demo_promo_codes SET used_count=used_count+1 WHERE code=?", (code,))
            db.execute("INSERT INTO audit_events VALUES(?,?,?,?,?)", (uuid.uuid4().hex,uid,"demo_promo_redeemed",code,now))
            return {"ok":True,"kind":"discount","discount":{"percent":promo["percent"],"expiresAt":iso(promo["expires_at"])},"demo":settings.demo_enabled}

    @app.get("/api/roulette")
    async def roulette_get(request: Request):
        if not settings.roulette_enabled: return error(404, "not_found", "Маршрут не найден.")
        user, denied = user_or_error(request)
        if denied: return denied
        if not allowed(user): return demo_error()
        with closing(connect(settings.database_path)) as db:
            return spin_status(db,user["telegram_id"],int(time.time()))

    @app.post("/api/roulette")
    async def roulette_post(request: Request):
        if not settings.roulette_enabled: return error(404, "not_found", "Маршрут не найден.")
        user, denied = user_or_error(request)
        if denied: return denied
        if not allowed(user): return demo_error()
        uid, now = user["telegram_id"], int(time.time())
        with transaction(settings.database_path) as db:
            last = db.execute("SELECT created_at FROM demo_spins WHERE user_id=? ORDER BY created_at DESC,rowid DESC LIMIT 1", (uid,)).fetchone()
            if last and now < last["created_at"] + 86400:
                return error(409, "already_spun", "Следующая прокрутка доступна через 24 часа.")
            ticket = secrets.randbelow(100000)
            prize = None
            for p in PRIZES:
                if ticket < p["weight"]:
                    prize = p
                    break
                ticket -= p["weight"]
            if prize is None: raise RuntimeError("invalid_prize_weights")
            spin_id = uuid.uuid4().hex
            expiry = now + 36000 if prize["kind"] == "discount" else None
            db.execute("INSERT INTO demo_spins VALUES(?,?,?,?,?,?)", (spin_id,uid,prize["kind"],prize["value"],now,expiry))
            db.execute("INSERT INTO audit_events VALUES(?,?,?,?,?)", (uuid.uuid4().hex,uid,"demo_roulette_spin",spin_id,now))
            if uid.isascii() and uid.isdigit():
                db.execute("INSERT INTO bot_deliveries(id,delivery_key,telegram_id,kind,spin_id,available_at) VALUES(?,?,?,?,?,?)", (uuid.uuid4().hex,f"roulette:{spin_id}",uid,"roulette",spin_id,now+86400))
            if prize["kind"] == "cash":
                db.execute("INSERT INTO demo_transactions VALUES(?,?,?,?,?,?,?)", (uuid.uuid4().hex,uid,prize["value"]*100,"Приз рулетки",f"roulette:{spin_id}","demo",now))
            result = {"kind":prize["kind"],"value":prize["value"],"createdAt":iso(now)}
            status = spin_status(db,uid,now)
        return {"result":result, **status}
