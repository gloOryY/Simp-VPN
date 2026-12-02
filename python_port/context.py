"""Context assembly for the server-rendered Mini App.

Collects the data each view needs, mirroring the logic of the JSON API
endpoints (features/orders) so a single browser session and the server-rendered
page always agree. All data is gathered from the SQLite database directly.
"""
from __future__ import annotations

import hashlib
import json
import re
import secrets
import time
import uuid
from contextlib import closing

from python_port.app import HEALTH, PRIVACY_URL, TERMS_URL, COOKIE, connect
from python_port.features import (DEFAULT_SETTINGS, PRIZES, active_discount,
                                 spin_status, iso)
from python_port.orders import snapshot, order_response


def _user_from_request(request, settings):
    token = request.cookies.get(COOKIE, "")
    if len(token) != 43 or any(c not in "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-" for c in token):
        return None
    digest = hashlib.sha256(token.encode()).hexdigest()
    with closing(connect(settings.database_path)) as conn:
        return conn.execute(
            "SELECT u.* FROM sessions s JOIN users u ON u.telegram_id=s.telegram_id "
            "WHERE s.token_hash=? AND s.expires_at>?", (digest, int(time.time()))).fetchone()


def build_config(settings) -> dict:
    from python_port.platega import TOPUP_MAX_KOPECKS, TOPUP_MIN_KOPECKS
    payment_enabled = bool(settings.platega_enabled or settings.rolly_enabled)
    demo_auth = bool(settings.demo_enabled and settings.local_insecure)
    return {
        "product": "Simpsons VPN",
        "environment": "production",
        "telegramAuthEnabled": bool(settings.bot_token),
        "miniAppUrl": settings.public_origin if settings.bot_token else None,
        "liveConnectivity": False,
        "supportTelegramUrl": None,
        "supportEmail": settings.support_email or None,
        "privacyUrl": PRIVACY_URL,
        "termsUrl": TERMS_URL,
        "paymentEnabled": payment_enabled,
        "demoAuthEnabled": demo_auth,
        "demoPaymentsEnabled": demo_auth,
        "plategaEnabled": payment_enabled,
        "demoScenariosEnabled": bool(settings.demo_enabled),
        "topupMinKopecks": TOPUP_MIN_KOPECKS,
        "topupMaxKopecks": TOPUP_MAX_KOPECKS,
        "reviewCode": settings.review_code or None,
        "rouletteEnabled": settings.roulette_enabled,
        "health": HEALTH,
        "environment_chip": "TELEGRAM MINI APP" if settings.bot_token else "DEMO MINI APP",
    }


def build_context(request, settings, *, tab="home", view="tab", flash="", section="FAQ") -> dict:
    config = build_config(settings)
    user = _user_from_request(request, settings)
    authed = bool(user)
    now = int(time.time())

    subscription = {"status": "none", "plan": None, "expiresAt": None, "health": HEALTH}
    balance = None
    referrals = None
    profile = None
    notification_capabilities = {"expiryReminder": True, "lowBalance": True, "promos": True,
                                 "trafficWarning": False, "news": False}
    discount = None
    plans = []
    order = None
    roulette = None
    promos = []
    retry_order = None
    can_use_demo = False
    is_admin = False
    selected_plan = None

    if user:
        uid = user["telegram_id"]
        with closing(connect(settings.database_path)) as db:
            subscription = snapshot(db, uid, settings.public_origin, now)
            # last / retry orders
            for key, filter_sql in (("retry_order", " AND status='provisioning_failed'"),):
                row = db.execute("SELECT id,reference,status FROM demo_orders WHERE user_id=? " + filter_sql + " ORDER BY rowid DESC LIMIT 1", (uid,)).fetchone()
                retry_order = dict(row) if row else None
            # discount (may be None)
            discount = active_discount(db, uid, now) if (settings.platega_enabled or settings.rolly_enabled
                                                        or (settings.demo_enabled and (settings.local_insecure or uid in settings.admin_ids))) else None
            # balance
            bal = db.execute("SELECT coalesce(sum(amount),0) FROM demo_transactions WHERE user_id=?", (uid,)).fetchone()[0]
            tx_rows = db.execute("SELECT description,amount,created_at FROM demo_transactions WHERE user_id=? ORDER BY created_at DESC, rowid DESC LIMIT 100", (uid,)).fetchall()
            balance = {"amountKopecks": bal, "transactions": [{"description": t["description"], "amountKopecks": t["amount"], "createdAt": iso(t["created_at"]), "status": "succeeded"} for t in tx_rows]}
            # profile
            prow = db.execute("SELECT email,settings FROM profiles WHERE user_id=?", (uid,)).fetchone()
            profile = {"telegramId": None if uid.startswith("demo-") else uid,
                       "username": user["username"], "displayName": user["display_name"],
                       "email": prow["email"] if prow else None,
                       "createdAt": iso(user["created_at"]),
                       "notificationSettings": json.loads(prow["settings"]) if prow else DEFAULT_SETTINGS}
            # referrals
            db.execute("INSERT OR IGNORE INTO referral_codes(user_id,code) VALUES(?,?)", (uid, secrets.token_hex(9)))
            rrow = db.execute("SELECT code FROM referral_codes WHERE user_id=?", (uid,)).fetchone()
            code = rrow["code"] if rrow else ""
            invited = db.execute("SELECT u.display_name,r.created_at FROM referrals r JOIN users u ON u.telegram_id=r.invitee WHERE r.referrer=? ORDER BY r.created_at DESC", (uid,)).fetchall()
            total = db.execute("SELECT coalesce(sum(amount),0) FROM demo_transactions WHERE user_id=? AND reference LIKE 'commission:%'", (uid,)).fetchone()[0]
            application = db.execute("SELECT status FROM partner_applications WHERE user_id=?", (uid,)).fetchone()
            bot = settings.bot_username
            bot_url = f"https://t.me/{bot}?start=ref{code}" if re.fullmatch(r"[A-Za-z0-9_]{5,32}", bot) else None
            short = settings.mini_app_short_name
            app_url = f"https://t.me/{bot}/{short}?startapp=ref{code}" if bot_url and re.fullmatch(r"[A-Za-z0-9_]{1,64}", short) else None
            referrals = {"code": code, "botUrl": bot_url, "appUrl": app_url,
                         "referrals": [{"displayName": i["display_name"], "createdAt": iso(i["created_at"])} for i in invited],
                         "totalKopecks": total, "partnerStatus": application["status"] if application else None}
            # roulette
            if settings.roulette_enabled:
                roulette = spin_status(db, uid, now)
            # admin promos
            is_admin = uid in settings.admin_ids
            if is_admin:
                prows = db.execute("SELECT * FROM demo_promo_codes ORDER BY created_at DESC,rowid DESC LIMIT 200").fetchall()
                promos = [{"id": x["code"], "code": x["code"], "percent": x["percent"], "maxUses": x["max_uses"],
                           "usedCount": x["used_count"], "expiresAt": iso(x["expires_at"])} for x in prows]
        can_use_demo = bool(settings.demo_enabled and (settings.local_insecure or uid in settings.admin_ids))

    # Public plan catalog: always built (with the user's discount when known).
    from python_port.orders import PLANS, LIFETIME_CODE, LIFETIME_PRICE
    with closing(connect(settings.database_path)) as db:
        inv = db.execute("SELECT available FROM plan_inventory WHERE plan_code=?", (LIFETIME_CODE,)).fetchone()
        available = inv["available"] if inv else 0
        percent = discount["percent"] if discount else 0
        plans = [{"code": code, "title": title, "durationDays": days,
                  "originalPriceKopecks": price,
                  "priceKopecks": price * (100 - percent) // 100,
                  "description": f"Подписка на {days} дней",
                  "devices": "1 устройство", "traffic": "Безлимит", "locations": "Германия, Нидерланды, Финляндия, Россия"}
                 for code, (title, days, price) in PLANS.items()]
        if available > 0:
            plans.append({"code": LIFETIME_CODE, "title": "Навсегда", "durationDays": None,
                          "originalPriceKopecks": LIFETIME_PRICE,
                          "priceKopecks": LIFETIME_PRICE * (100 - percent) // 100,
                          "available": available, "description": "Подписка без ограничения по времени",
                          "devices": "Без ограничений", "traffic": "Безлимит", "locations": "Германия, Нидерланды, Финляндия, Россия"})

    # checkout order / result order
    if view in ("checkout", "result"):
        code = request.query_params.get("code", "")
        order_id = request.query_params.get("order", "")
        if user and code:
            with closing(connect(settings.database_path)) as db:
                sel = next((p for p in plans if p.get("code") == code), None)
                if sel:
                    selected_plan = sel
                    from python_port.orders import LIFETIME_CODE, PLANS
                    _now = int(time.time())
                    _percentage = discount["percent"] if discount else 0
                    title, days, price = ("Навсегда", 0, sel["priceKopecks"]) if code == LIFETIME_CODE else PLANS.get(code, (sel["title"], sel.get("durationDays"), sel["priceKopecks"]))
                    # Prefer an existing pending order for this plan so a page
                    # refresh does not spawn duplicates.
                    exist = db.execute("SELECT * FROM demo_orders WHERE user_id=? AND plan_code=? AND status='pending' ORDER BY rowid DESC LIMIT 1", (uid, code)).fetchone()
                    if exist:
                        order = order_response(exist)
                    else:
                        oid, reference = str(uuid.uuid4()), "NL-" + secrets.token_hex(6).upper()
                        db.execute("INSERT INTO demo_orders(id,user_id,reference,plan_code,plan_title,duration_days,price,discount_percent,discount_expires_at,request_key,status,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
                                   (oid, uid, reference, code, title, days, sel["priceKopecks"], _percentage, None, None, "pending", _now))
                        order = order_response(db.execute("SELECT * FROM demo_orders WHERE id=?", (oid,)).fetchone())
        if user and order_id:
            with closing(connect(settings.database_path)) as db:
                orow = db.execute("SELECT * FROM demo_orders WHERE id=? AND user_id=?", (order_id, uid)).fetchone()
                if orow:
                    order = order_response(orow)

    return {
        "config": config, "user": dict(user) if user else None, "authed": authed,
        "subscription": subscription, "balance": balance, "referrals": referrals,
        "profile": profile, "notification_capabilities": notification_capabilities,
        "discount": discount, "plans": plans, "order": order, "selected_plan": selected_plan,
        "roulette": roulette, "promos": promos, "retry_order": retry_order,
        "can_use_demo": can_use_demo, "admin": is_admin, "tab": tab, "view": view,
        "flash": flash, "section": section, "settings": settings,
    }
