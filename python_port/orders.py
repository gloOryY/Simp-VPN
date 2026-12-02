"""Subscription orders: demo balance payments and real Platega checkout.

With Platega disabled this is a local/admin simulator. With Platega enabled
any authenticated user can create orders, pay via Platega and pay from a real
balance; VPN provisioning itself stays demo/manual.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import re
import secrets
import time
import uuid
from contextlib import closing

from fastapi import Request
from fastapi.responses import JSONResponse, PlainTextResponse

from python_port.app import HEALTH, connect, error, limited_json
from python_port.features import active_discount, iso, transaction

PLANS = {"30-days": ("30 дней", 30, 9000), "60-days": ("60 дней", 60, 18000), "90-days": ("90 дней", 90, 27000)}
# Catalog-only: no real payment, purchase or automatic VPN credential exists.
LIFETIME_CODE = "lifetime"
LIFETIME_PRICE = 110000


def make_token(db, uid: str, version: int) -> str:
    # Demo-only key, stored with the demo DB. These tokens NEVER authorize VPN traffic.
    db.execute("INSERT OR IGNORE INTO demo_metadata(key,value) VALUES('demo_token_key',?)", (secrets.token_hex(32),))
    key = bytes.fromhex(db.execute("SELECT value FROM demo_metadata WHERE key='demo_token_key'").fetchone()[0])
    digest = hmac.new(key, f"{uid}:{version}".encode(), hashlib.sha256).digest()
    return base64.urlsafe_b64encode(digest).decode().rstrip("=")


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def fulfill_paid_order(db, settings, order, now: int, *, demo: bool = True, charge_balance: bool = True) -> dict:
    """Grant a paid order and return provisioning info.

    The caller holds the IMMEDIATE transaction and has already validated that
    the order may be paid. ``charge_balance`` deducts the price from the
    balance ledger (balance payments); direct provider payments skip it.
    """
    uid = order["user_id"]
    if order["plan_code"] == LIFETIME_CODE:
        claimed = db.execute("UPDATE plan_inventory SET available=available-1 WHERE plan_code=? AND available>0", (LIFETIME_CODE,)).rowcount
        if not claimed and charge_balance:
            # Balance payment without stock: reject before charging.
            return {"status": "out_of_stock", "lastError": None}
        # A confirmed provider payment must never be dropped: lifetime is
        # fulfilled manually anyway, the owner tops up stock and issues it.
        if charge_balance:
            db.execute("INSERT INTO demo_transactions VALUES(?,?,?,?,?,?,?)", (uuid.uuid4().hex, uid, -order['price'], 'Покупка: ручная выдача' if demo else 'Покупка «Навсегда» (ручная выдача)', f'purchase:{order["id"]}', 'demo' if demo else 'balance', now))
        db.execute("UPDATE demo_orders SET status='manual_required',paid_at=? WHERE id=?", (now,order["id"]))
        db.execute("INSERT INTO audit_events VALUES(?,?,?,?,?)", (uuid.uuid4().hex,uid,'demo_lifetime_manual_required' if demo else 'lifetime_manual_required',order['reference'],now))
        for target_id in settings.fulfillment_targets:
            db.execute("INSERT OR IGNORE INTO bot_deliveries(id,delivery_key,telegram_id,kind,spin_id,available_at) VALUES(?,?,?,?,?,?)", (uuid.uuid4().hex, f'manual_lifetime:{order["id"]}:{target_id}',target_id,'manual_lifetime',order["id"],now))
        return {"status": "manual_required", "lastError": None}
    balance = db.execute("SELECT coalesce(sum(amount),0) FROM demo_transactions WHERE user_id=?", (uid,)).fetchone()[0]
    if charge_balance:
        db.execute("INSERT INTO demo_transactions VALUES(?,?,?,?,?,?,?)", (uuid.uuid4().hex,uid,-order["price"],"Покупка подписки" if demo else "Покупка подписки (с баланса)",f"purchase:{order['id']}","demo" if demo else "balance",now))
    current = db.execute("SELECT * FROM demo_entitlements WHERE user_id=?", (uid,)).fetchone()
    starts = max(now,current["expires_at"]) if current else now
    expires = starts + order["duration_days"] * 86400
    if current:
        db.execute("UPDATE demo_entitlements SET plan_title=?,duration_days=?,starts_at=?,expires_at=?,status='active' WHERE user_id=?", (order["plan_title"],order["duration_days"],starts,expires,uid))
    else:
        db.execute("INSERT INTO demo_entitlements(user_id,plan_title,duration_days,starts_at,expires_at,status) VALUES(?,?,?,?,?,'active')", (uid,order["plan_title"],order["duration_days"],starts,expires))
    db.execute("INSERT INTO demo_grants VALUES(?,?,?,?)", (order["id"],uid,starts,expires))
    ent = db.execute("SELECT * FROM demo_entitlements WHERE user_id=?", (uid,)).fetchone()
    if not ent["token_hash"]:
        token = make_token(db,uid,ent["token_version"])
        db.execute("UPDATE demo_entitlements SET token_hash=? WHERE user_id=?", (token_hash(token),uid))
    db.execute("UPDATE demo_orders SET status='provisioned',paid_at=?,completed_at=? WHERE id=?", (now,now,order["id"]))
    db.execute("INSERT INTO audit_events VALUES(?,?,?,?,?)", (uuid.uuid4().hex,uid,"demo_order_paid" if demo else "order_paid",order["reference"],now))
    if uid.isascii() and uid.isdigit():
        db.execute("INSERT OR IGNORE INTO bot_deliveries(id,delivery_key,telegram_id,kind,spin_id,available_at) VALUES(?,?,?,?,?,?)", (uuid.uuid4().hex, f"order:{order['id']}:provisioned", uid, "provisioning", order["id"], now))
        profile = db.execute("SELECT settings FROM profiles WHERE user_id=?", (uid,)).fetchone()
        try:
            low_balance_enabled = bool(profile and json.loads(profile['settings']).get('lowBalance') is True)
        except (ValueError, TypeError, AttributeError):
            low_balance_enabled = False
        if charge_balance and low_balance_enabled and balance - order['price'] < min(plan[2] for plan in PLANS.values()):
            db.execute("INSERT OR IGNORE INTO bot_deliveries(id,delivery_key,telegram_id,kind,available_at) VALUES(?,?,?,?,?)", (uuid.uuid4().hex, f"low_balance:{order['id']}", uid, "low_balance", now))
    return {"status": "succeeded", "lastError": None}


def order_response(row):
    return {"id":row["id"], "reference":row["reference"], "status":row["status"],
            "plan":{"code":row["plan_code"],"title":row["plan_title"],"durationDays":row["duration_days"]},
            "priceKopecks":row["price"],"legacyPriceStars":None,"currency":"RUB",
            "createdAt":iso(row["created_at"]),"paidAt":iso(row["paid_at"]) if row["paid_at"] else None,
            "completedAt":iso(row["completed_at"]) if row["completed_at"] else None}


def snapshot(db, uid: str, origin: str, now: int):
    row = db.execute("SELECT * FROM demo_entitlements WHERE user_id=?", (uid,)).fetchone()
    if not row:
        return {"status":"none","plan":None,"startsAt":None,"expiresAt":None,"profileUrl":None,"credentialState":None,"health":HEALTH,"demo":True}
    status = "expired" if row["expires_at"] <= now or row["status"] == "expired" else row["status"]
    token = make_token(db,uid,row["token_version"]) if row["token_hash"] else None
    return {"status":status,"plan":{"title":row["plan_title"],"durationDays":row["duration_days"]},
            "startsAt":iso(row["starts_at"]),"expiresAt":iso(row["expires_at"]),
            "profileUrl":f"{origin}/sub/{token}" if token else None,
            "credentialState":"active" if status == "active" else ("revoked" if status == "expired" else "unknown"),
            "health":HEALTH,"demo":True}


def public_profile(db, token: str, now: int):
    if not re.fullmatch(r"[A-Za-z0-9_-]{43}", token):
        return PlainTextResponse("# Подписка не найдена.\n", status_code=404)
    row = db.execute("SELECT status,expires_at FROM demo_entitlements WHERE token_hash=?", (token_hash(token),)).fetchone()
    if not row: return PlainTextResponse("# Подписка не найдена.\n", status_code=404)
    if row["status"] != "active" or row["expires_at"] <= now:
        return PlainTextResponse("# Подписка не активна.\n", status_code=410)
    return PlainTextResponse("# Simpsons VPN — профиль подписки\n# Профиль подтверждает подписку; ключи подключения не хранятся.\n")


def register_orders(app, settings, current_user):
    def demo_only(user):
        return settings.demo_enabled and (settings.local_insecure or user["telegram_id"] in settings.admin_ids)

    def authorize(request):
        if settings.platega_enabled or settings.rolly_enabled:
            user = current_user(request)
            if not user: return None, error(401,"authentication_required","Необходимо войти.")
            return user, None
        if not settings.demo_enabled: return None, error(403,"demo_disabled","Функция недоступна: требуется локальный режим.")
        user = current_user(request)
        if not user: return None, error(401,"authentication_required","Необходимо войти.")
        if not settings.local_insecure and user["telegram_id"] not in settings.admin_ids:
            return None, error(403,"demo_disabled","Демо доступно только администратору.")
        return user, None

    @app.post("/api/orders")
    async def create_order(request: Request):
        user, denied = authorize(request)
        if denied: return denied
        body = await limited_json(request)
        plan_code = body.get("planCode") if body else None
        if not isinstance(plan_code,str) or (plan_code not in PLANS and plan_code != LIFETIME_CODE):
            return error(400,"invalid_plan","Выберите тариф из каталога.")
        key = request.headers.get("idempotency-key", "")
        if key and not re.fullmatch(r"[A-Za-z0-9_-]{16,80}", key):
            return error(400,"invalid_idempotency_key","Некорректный ключ запроса.")
        uid, now = user["telegram_id"],int(time.time())
        with transaction(settings.database_path) as db:
            if key:
                old = db.execute("SELECT * FROM demo_orders WHERE user_id=? AND request_key=?", (uid,key)).fetchone()
                if old:
                    if old["plan_code"] != plan_code: return error(409,"idempotency_conflict","Ключ уже использован с другим тарифом.")
                    return {"order":order_response(old),"duplicate":True}
            if plan_code == LIFETIME_CODE:
                stock = db.execute("SELECT available FROM plan_inventory WHERE plan_code=?", (LIFETIME_CODE,)).fetchone()
                if not stock or stock['available'] <= 0:
                    return error(409,"out_of_stock","Тарифа «Навсегда» нет в наличии.")
                title,days,price = "Навсегда", 0, LIFETIME_PRICE
            else:
                title,days,price = PLANS[plan_code]
            discount = active_discount(db,uid,now)
            percentage = discount["percent"] if discount else 0
            # Get the deadline from its ISO representation so the snapshot remains absolute.
            from datetime import datetime
            expiry = int(datetime.fromisoformat(discount["expiresAt"].replace("Z","+00:00")).timestamp()) if discount else None
            oid, reference = str(uuid.uuid4()), "NL-" + secrets.token_hex(6).upper()
            db.execute("INSERT INTO demo_orders(id,user_id,reference,plan_code,plan_title,duration_days,price,discount_percent,discount_expires_at,request_key,status,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)", (oid,uid,reference,plan_code,title,days,price*(100-percentage)//100,percentage,expiry,key or None,"pending",now))
            db.execute("INSERT INTO audit_events VALUES(?,?,?,?,?)", (uuid.uuid4().hex,uid,"demo_order_created",reference,now))
            order = db.execute("SELECT * FROM demo_orders WHERE id=?", (oid,)).fetchone()
        return JSONResponse({"order":order_response(order),"duplicate":False}, status_code=201)

    @app.get("/api/orders/{order_id}")
    async def get_order(order_id: str, request: Request):
        user, denied = authorize(request)
        if denied: return denied
        with closing(connect(settings.database_path)) as db:
            order = db.execute("SELECT * FROM demo_orders WHERE id=? AND user_id=?", (order_id,user["telegram_id"])).fetchone()
        if not order: return error(404,"order_not_found","Заказ не найден.")
        return {"order":order_response(order)}

    @app.post("/api/orders/{order_id}/demo-pay")
    async def demo_pay(order_id: str, request: Request):
        user, denied = authorize(request)
        if denied: return denied
        body = await limited_json(request)
        scenario = body.get("scenario") if body else None
        if scenario not in ("success","cancelled","provisioning_failure","amount_mismatch"):
            return error(400,"invalid_scenario","Выберите сценарий.")
        # "success" pays from the balance: once Platega top-ups exist that is a
        # real purchase; the failure scenarios stay a local/admin simulation.
        demo = demo_only(user)
        if scenario != "success" and not demo:
            return error(403,"demo_disabled","Сценарий недоступен: требуется локальный режим.")
        uid,now = user["telegram_id"],int(time.time())
        with transaction(settings.database_path) as db:
            order = db.execute("SELECT * FROM demo_orders WHERE id=? AND user_id=?", (order_id,uid)).fetchone()
            if not order: return error(404,"order_not_found","Заказ не найден.")
            if order["status"] != "pending":
                if order["paid_at"] is not None:
                    return {"order":order_response(order),"provisioning":None,"duplicate":True,"demo":demo}
                return error(409,"order_not_pending","Этот заказ уже нельзя оплатить.")
            if scenario == "amount_mismatch": return error(409,"payment_mismatch","Сумма не совпала. Доступ не выдан.")
            if scenario == "cancelled":
                db.execute("UPDATE demo_orders SET status='cancelled' WHERE id=?", (order_id,))
                order = db.execute("SELECT * FROM demo_orders WHERE id=?", (order_id,)).fetchone()
                return {"order":order_response(order),"provisioning":None,"duplicate":False,"demo":demo}
            if order["discount_percent"] and (order["discount_expires_at"] is None or order["discount_expires_at"] <= now):
                return error(409,"discount_expired","Срок скидки закончился. Выберите тариф заново.")
            balance = db.execute("SELECT coalesce(sum(amount),0) FROM demo_transactions WHERE user_id=?", (uid,)).fetchone()[0]
            if balance < order["price"]: return error(409,"insufficient_balance","Недостаточно средств на балансе. Пополните баланс." if not demo else "Недостаточно средств на балансе.")
            if order['plan_code'] == LIFETIME_CODE and scenario == 'provisioning_failure':
                return error(400,'invalid_scenario','Для ручной выдачи используйте сценарий успешной оплаты.')
            if scenario == "provisioning_failure":
                # Simulated provisioning failure: payment recorded, access not
                # issued; the order stays visible for the retry endpoint.
                db.execute("INSERT INTO demo_transactions VALUES(?,?,?,?,?,?,?)", (uuid.uuid4().hex,uid,-order["price"],"Покупка подписки",f"purchase:{order_id}","demo",now))
                current = db.execute("SELECT * FROM demo_entitlements WHERE user_id=?", (uid,)).fetchone()
                starts = max(now,current["expires_at"]) if current else now
                expires = starts + order["duration_days"] * 86400
                if current:
                    db.execute("UPDATE demo_entitlements SET plan_title=?,duration_days=?,starts_at=?,expires_at=?,status='support_required' WHERE user_id=?", (order["plan_title"],order["duration_days"],starts,expires,uid))
                else:
                    db.execute("INSERT INTO demo_entitlements(user_id,plan_title,duration_days,starts_at,expires_at,status) VALUES(?,?,?,?,?,'support_required')", (uid,order["plan_title"],order["duration_days"],starts,expires))
                db.execute("INSERT INTO demo_grants VALUES(?,?,?,?)", (order_id,uid,starts,expires))
                db.execute("UPDATE demo_orders SET status='provisioning_failed',paid_at=?,completed_at=NULL WHERE id=?", (now,order_id))
                db.execute("INSERT INTO audit_events VALUES(?,?,?,?,?)", (uuid.uuid4().hex,uid,"demo_order_paid",order["reference"],now))
                if uid.isascii() and uid.isdigit():
                    db.execute("INSERT OR IGNORE INTO bot_deliveries(id,delivery_key,telegram_id,kind,spin_id,available_at) VALUES(?,?,?,?,?,?)", (uuid.uuid4().hex, f"order:{order_id}:provisioning_failed", uid, "provisioning", order_id, now))
                order = db.execute("SELECT * FROM demo_orders WHERE id=?", (order_id,)).fetchone()
                return {"order":order_response(order),"provisioning":{"status":"failed","lastError":"Сбой выдачи"},"duplicate":False,"demo":demo}
            result = fulfill_paid_order(db, settings, order, now, demo=demo)
            if result["status"] == "out_of_stock":
                return error(409,"out_of_stock","Тариф «Навсегда» закончился; баланс не списан.")
            order = db.execute("SELECT * FROM demo_orders WHERE id=?", (order_id,)).fetchone()
        return {"order":order_response(order),"provisioning":result,"duplicate":False,"demo":demo}

    @app.post("/api/orders/{order_id}/retry")
    async def retry(order_id: str, request: Request):
        user, denied = authorize(request)
        if denied: return denied
        uid,now = user["telegram_id"],int(time.time())
        with transaction(settings.database_path) as db:
            order = db.execute("SELECT * FROM demo_orders WHERE id=? AND user_id=?", (order_id,uid)).fetchone()
            ent = db.execute("SELECT * FROM demo_entitlements WHERE user_id=?", (uid,)).fetchone()
            if not order: return error(404,"order_not_found","Заказ не найден.")
            if order["status"] != "provisioning_failed" or not ent or ent["expires_at"] <= now:
                return error(409,"retry_not_available","Повторная выдача недоступна.")
            # Do not resurrect an old failure after a newer order has replaced its entitlement.
            newer = db.execute("SELECT id FROM demo_orders WHERE user_id=? AND paid_at IS NOT NULL ORDER BY rowid DESC LIMIT 1", (uid,)).fetchone()
            if not newer or newer["id"] != order_id: return error(409,"retry_not_available","Заказ уже заменён новым.")
            token = make_token(db,uid,ent["token_version"])
            db.execute("UPDATE demo_entitlements SET status='active',token_hash=? WHERE user_id=?", (token_hash(token),uid))
            db.execute("UPDATE demo_orders SET status='provisioned',completed_at=? WHERE id=?", (now,order_id))
            if uid.isascii() and uid.isdigit():
                db.execute("INSERT OR IGNORE INTO bot_deliveries(id,delivery_key,telegram_id,kind,spin_id,available_at) VALUES(?,?,?,?,?,?)", (uuid.uuid4().hex, f"order:{order_id}:retry", uid, "provisioning", order_id, now))
        return {"status":"succeeded","demo":True}

    @app.get("/api/me/subscription")
    async def subscription(request: Request):
        user, denied = authorize(request)
        if denied: return denied
        with transaction(settings.database_path) as db:
            return snapshot(db,user["telegram_id"],settings.public_origin,int(time.time()))

    @app.post("/api/me/subscription/rotate-url")
    async def rotate(request: Request):
        user, denied = authorize(request)
        if denied: return denied
        uid = user["telegram_id"]
        with transaction(settings.database_path) as db:
            ent = db.execute("SELECT * FROM demo_entitlements WHERE user_id=?", (uid,)).fetchone()
            if not ent or not ent["token_hash"]: return error(409,"subscription_not_ready","Ссылка пока недоступна.")
            version = ent["token_version"] + 1
            token = make_token(db,uid,version)
            db.execute("UPDATE demo_entitlements SET token_version=?,token_hash=? WHERE user_id=?", (version,token_hash(token),uid))
            db.execute("INSERT INTO audit_events VALUES(?,?,?,?,?)", (uuid.uuid4().hex,uid,"demo_subscription_rotated",None,int(time.time())))
        return {"profileUrl":f"{settings.public_origin}/sub/{token}"}

    @app.post("/api/demo/expire")
    async def expire(request: Request):
        user, denied = authorize(request)
        if denied: return denied
        # Expiry simulation is a demo-only scenario; real subscriptions are not
        # expired by a client request.
        if not demo_only(user):
            return error(403,"demo_disabled","Сценарий экспирации недоступен: требуется локальный режим.")
        uid,now = user["telegram_id"],int(time.time())
        with transaction(settings.database_path) as db:
            db.execute("UPDATE demo_entitlements SET status='expired',expires_at=? WHERE user_id=?", (now,uid))
            return {"subscription":snapshot(db,uid,settings.public_origin,now),"demo":True}
