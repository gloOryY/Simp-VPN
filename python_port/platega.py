"""Platega payment gateway: checkout creation, status re-reads and callbacks.

Real payment provider (https://app.platega.io, API v2). Every transaction is
created with mandatory buyer metadata (metadata.user_email; for Telegram shops
the documented fallback is {telegram_id}@telegram.org). A payment is confirmed
only after the transaction status is re-read from the API and the amount is
verified; callbacks (which the provider retries) are processed idempotently.
VPN provisioning stays demo/manual — this module handles money only.
"""
from __future__ import annotations

import json
import secrets
import sqlite3
import time
import urllib.error
import urllib.request
import uuid
from contextlib import closing

from fastapi import Request
from fastapi.responses import JSONResponse

from python_port.app import connect, error, limited_json
from python_port.features import iso, transaction

# Provider cap: one transaction may not exceed 10 000 ₽.
TOPUP_MIN_KOPECKS = 10_000
TOPUP_MAX_KOPECKS = 1_000_000
ORDER_MAX_KOPECKS = 1_000_000
WEBHOOK_PATH = "/api/platega/webhook"
API_VERSION_PREFIX = "/v2"  # creation lives under /v2, status reads under the root


class PlategaError(RuntimeError):
    """A Platega API call failed or returned an unusable response."""


def build_client(settings) -> "PlategaClient":
    return PlategaClient(settings.platega_merchant_id, settings.platega_secret, settings.platega_base_url)


class PlategaClient:
    """Minimal stdlib merchant-API client; no third-party HTTP dependencies."""

    def __init__(self, merchant_id: str, secret: str, base_url: str, timeout: float = 15.0):
        self.merchant_id = merchant_id
        self.secret = secret
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout

    def _request(self, method: str, path: str, body: dict | None = None) -> dict:
        payload = None if body is None else json.dumps(body).encode()
        request = urllib.request.Request(
            self.base_url + path,
            data=payload,
            method=method,
            headers={"Content-Type": "application/json", "Accept": "application/json",
                     "X-MerchantId": self.merchant_id, "X-Secret": self.secret},
        )
        try:
            with urllib.request.urlopen(request, timeout=self.timeout) as response:
                content = response.read(1_048_577)
        except urllib.error.HTTPError as exc:
            raise PlategaError(f"Platega API returned HTTP {exc.code}") from exc
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            raise PlategaError(f"Platega API is unreachable: {exc}") from exc
        if len(content) > 1_048_576:
            raise PlategaError("Platega API response is too large")
        if not content:
            raise PlategaError("Platega API returned an empty response")
        try:
            data = json.loads(content)
        except (ValueError, UnicodeError) as exc:
            raise PlategaError("Platega API returned a non-JSON response") from exc
        if not isinstance(data, dict):
            raise PlategaError("Platega API returned an unexpected response shape")
        return data

    def create_transaction(self, *, amount_kopecks: int, description: str, user_email: str,
                           user_id: str, return_url: str | None = None,
                           failed_url: str | None = None, payload: dict | None = None) -> dict:
        """POST /v2/transaction/process → {transactionId, redirect, status}."""
        if type(amount_kopecks) is not int or amount_kopecks <= 0:
            raise PlategaError("transaction amount must be positive integer kopecks")
        # RUB decimal: whole rubles stay integers, kopecks keep two decimals.
        amount = amount_kopecks // 100 if amount_kopecks % 100 == 0 else round(amount_kopecks / 100, 2)
        body: dict = {"paymentDetails": {"amount": amount, "currency": "RUB"}, "description": description}
        if return_url:
            body["return"] = return_url
        if failed_url:
            body["failedUrl"] = failed_url
        if payload is not None:
            body["payload"] = payload
        # metadata is mandatory; user_email identifies the buyer across payments.
        body["metadata"] = {"user_email": user_email, "userId": user_id}
        data = self._request("POST", API_VERSION_PREFIX + "/transaction/process", body)
        transaction_id = data.get("transactionId") or data.get("id")
        redirect = data.get("redirect")
        if not isinstance(transaction_id, str) or not transaction_id:
            raise PlategaError("Platega API response has no transactionId")
        if not isinstance(redirect, str) or not redirect.startswith(("http://", "https://")):
            raise PlategaError("Platega API response has no payment form redirect")
        return {"transactionId": transaction_id, "redirect": redirect, "status": data.get("status")}

    def get_transaction(self, transaction_id: str) -> dict:
        """GET /transaction/{id} — authoritative status and paymentDetails."""
        data = self._request("GET", f"/transaction/{transaction_id}")
        status = data.get("status")
        if not isinstance(status, str) or not status:
            raise PlategaError("Platega API status response has no status")
        return data


def rub_text(amount_kopecks: int) -> str:
    whole, rest = divmod(amount_kopecks, 100)
    return f"{whole} ₽" if rest == 0 else f"{whole + rest / 100:.2f} ₽"


def _buyer_email(db, uid: str) -> str | None:
    row = db.execute("SELECT email FROM profiles WHERE user_id=?", (uid,)).fetchone()
    email = (row["email"] or "").strip() if row else ""
    if email and len(email) <= 254 and "@" in email[1:-1]:
        return email
    return None


def resolve_buyer_email(db, uid: str) -> str:
    """metadata.user_email per the Platega docs: the collected buyer email, or
    the documented Telegram-shop fallback {telegram_id}@telegram.org (constant
    per buyer, numeric from.id — never the mutable username)."""
    email = _buyer_email(db, uid)
    return email if email else f"{uid}@telegram.org"


def _fresh_reference(db, reference: str) -> str:
    for suffix in range(2, 60):
        candidate = f"{reference}:{suffix}"
        if not db.execute("SELECT 1 FROM payments WHERE reference=?", (candidate,)).fetchone():
            return candidate
    raise RuntimeError("payment_reference_exhausted")


def _credit_topup(db, record, now: int) -> None:
    """Credit a confirmed top-up to the balance ledger plus referral bonus."""
    uid = record["user_id"]
    tx_id = uuid.uuid4().hex
    db.execute("INSERT INTO demo_transactions VALUES(?,?,?,?,?,?,?)",
               (tx_id, uid, record["amount_kopecks"], "Пополнение баланса", record["reference"], "platega", now))
    referral = db.execute("SELECT referrer FROM referrals WHERE invitee=?", (uid,)).fetchone()
    if referral:
        db.execute("INSERT INTO demo_transactions VALUES(?,?,?,?,?,?,?)",
                   (uuid.uuid4().hex, referral["referrer"], record["amount_kopecks"] // 4,
                    "Реферальное начисление", f"commission:{tx_id}", "platega", now))


def apply_payment_status(db, settings, record, data: dict, now: int) -> str:
    """Apply the authoritative API status to one payment row; idempotent.

    The caller holds the IMMEDIATE transaction and passes a freshly read row.
    CONFIRMED credits only after the amount from the API matches the record.
    """
    current = db.execute("SELECT * FROM payments WHERE transaction_id=?",
                         (record["transaction_id"],)).fetchone()
    if not current:
        return "missing"
    status = str(data.get("status") or "").upper()
    if current["status"] in ("partially_refunded", "disputed"):
        return current["status"]
    # Refund/dispute states exist only in callbacks (not in GET status), so the
    # callback value is accepted for already-confirmed payments; money movement
    # is resolved manually by the owner via the audit trail.
    if status in ("PARTIALLY_REFUNDED", "DISPUTED") and current["status"] == "confirmed":
        final = "partially_refunded" if status == "PARTIALLY_REFUNDED" else "disputed"
        db.execute("UPDATE payments SET status=?,processed_at=?,updated_at=? WHERE transaction_id=?",
                   (final, now, now, current["transaction_id"]))
        db.execute("INSERT INTO audit_events VALUES(?,?,?,?,?)",
                   (uuid.uuid4().hex, current["user_id"], f"payment_{final}", current["transaction_id"], now))
        return final
    if current["status"] != "pending":
        return current["status"]
    if status == "CONFIRMED":
        details = data.get("paymentDetails") if isinstance(data.get("paymentDetails"), dict) else {}
        raw_amount = details.get("amount", data.get("amount"))
        try:
            paid_kopecks = round(float(raw_amount) * 100)
        except (TypeError, ValueError):
            paid_kopecks = -1
        if paid_kopecks != current["amount_kopecks"]:
            db.execute("UPDATE payments SET status='amount_mismatch',processed_at=?,updated_at=? WHERE transaction_id=?",
                       (now, now, current["transaction_id"]))
            db.execute("INSERT INTO audit_events VALUES(?,?,?,?,?)",
                       (uuid.uuid4().hex, current["user_id"], "payment_amount_mismatch", current["transaction_id"], now))
            return "amount_mismatch"
        if current["kind"] == "topup":
            _credit_topup(db, current, now)
        else:
            from python_port.orders import fulfill_paid_order
            order = db.execute("SELECT * FROM demo_orders WHERE id=?", (current["order_id"],)).fetchone()
            if order and order["status"] == "pending":
                fulfill_paid_order(db, settings, order, now, demo=False, charge_balance=False)
            else:
                db.execute("INSERT INTO audit_events VALUES(?,?,?,?,?)",
                           (uuid.uuid4().hex, current["user_id"], "payment_order_skip", current["transaction_id"], now))
        db.execute("UPDATE payments SET status='confirmed',processed_at=?,updated_at=? WHERE transaction_id=?",
                   (now, now, current["transaction_id"]))
        return "confirmed"
    if status == "CANCELED":
        db.execute("UPDATE payments SET status='canceled',processed_at=?,updated_at=? WHERE transaction_id=?",
                   (now, now, current["transaction_id"]))
        return "canceled"
    if status == "CHARGEBACKED":
        db.execute("UPDATE payments SET status='chargebacked',processed_at=?,updated_at=? WHERE transaction_id=?",
                   (now, now, current["transaction_id"]))
        db.execute("INSERT INTO audit_events VALUES(?,?,?,?,?)",
                   (uuid.uuid4().hex, current["user_id"], "payment_chargebacked", current["transaction_id"], now))
        return "chargebacked"
    return "pending"


def start_topup_payment(settings, uid: str, amount_kopecks, key: str):
    """Create a real top-up transaction; idempotent per Idempotency-Key."""
    if type(amount_kopecks) is not int or not TOPUP_MIN_KOPECKS <= amount_kopecks <= TOPUP_MAX_KOPECKS:
        return error(400, "invalid_topup", "Сумма пополнения — от 100 до 10 000 ₽: лимит провайдера на одну операцию.")
    if uid.startswith("demo-"):
        return error(403, "demo_user", "Реальная оплата недоступна в демо-сессии.")
    created: dict | None = None
    try:
        with transaction(settings.database_path) as db:
            reference = f"topup:{uid}:{key}"
            existing = db.execute("SELECT * FROM payments WHERE reference=?", (reference,)).fetchone()
            if existing:
                if existing["amount_kopecks"] != amount_kopecks:
                    return error(409, "idempotency_conflict", "Ключ уже использован с другой суммой.")
                if existing["status"] == "pending":
                    return {"pending": True, "duplicate": True, "redirect": existing["redirect"],
                            "transactionId": existing["transaction_id"]}
                if existing["status"] == "confirmed":
                    return {"pending": True, "duplicate": True, "alreadyConfirmed": True,
                            "redirect": None, "transactionId": existing["transaction_id"]}
                # A failed/canceled attempt starts a fresh provider transaction.
                reference = _fresh_reference(db, reference)
            client = build_client(settings)
            buyer = resolve_buyer_email(db, uid)
            created = client.create_transaction(
                amount_kopecks=amount_kopecks,
                description=f"Пополнение баланса Simpsons VPN на {rub_text(amount_kopecks)}",
                user_email=buyer,
                user_id=uid,
                return_url=settings.public_origin,
                failed_url=settings.public_origin,
                payload={"kind": "topup", "reference": reference, "userId": uid, "amountKopecks": amount_kopecks},
            )
            now = int(time.time())
            db.execute("INSERT INTO payments(transaction_id,kind,user_id,reference,order_id,email,"
                       "amount_kopecks,redirect,status,processed_at,created_at,updated_at) "
                       "VALUES(?,?,?,?,?,?,?,?,?,NULL,?,?)",
                       (created["transactionId"], "topup", uid, reference, None, buyer,
                        amount_kopecks, created["redirect"], "pending", now, now))
    except PlategaError:
        return error(503, "payment_provider_unavailable", "Платёжный провайдер недоступен. Попробуйте позже.")
    except sqlite3.IntegrityError:
        return error(409, "payment_conflict", "Транзакция уже зарегистрирована. Обновите страницу.")
    return {"pending": True, "duplicate": False, "redirect": created["redirect"],
            "transactionId": created["transactionId"]}


def start_order_payment(settings, uid: str, order):
    """Create a real checkout transaction for a pending order."""
    if uid.startswith("demo-"):
        return error(403, "demo_user", "Реальная оплата недоступна в демо-сессии.")
    if order["status"] != "pending":
        return {"redirect": None, "transactionId": None, "duplicate": True, "orderStatus": order["status"]}
    if order["price"] > ORDER_MAX_KOPECKS:
        return error(400, "amount_over_limit", "Стоимость заказа превышает лимит провайдера — 10 000 ₽ за операцию.")
    now = int(time.time())
    if order["discount_percent"] and (order["discount_expires_at"] is None or order["discount_expires_at"] <= now):
        return error(409, "discount_expired", "Срок скидки закончился. Выберите тариф заново.")
    created: dict | None = None
    try:
        with transaction(settings.database_path) as db:
            reference = f"order:{order['reference']}"
            existing = db.execute("SELECT * FROM payments WHERE kind='order' AND order_id=? "
                                  "ORDER BY created_at DESC LIMIT 1", (order["id"],)).fetchone()
            if existing:
                if existing["status"] == "pending":
                    return {"pending": True, "duplicate": True, "redirect": existing["redirect"],
                            "transactionId": existing["transaction_id"]}
                if existing["status"] == "confirmed":
                    return {"redirect": None, "transactionId": existing["transaction_id"],
                            "duplicate": True, "orderStatus": "confirmed"}
                reference = _fresh_reference(db, reference)
            client = build_client(settings)
            buyer = resolve_buyer_email(db, uid)
            created = client.create_transaction(
                amount_kopecks=order["price"],
                description=f"Подписка Simpsons VPN — {order['plan_title']}",
                user_email=buyer,
                user_id=uid,
                return_url=settings.public_origin,
                failed_url=settings.public_origin,
                payload={"kind": "order", "orderId": order["id"], "orderReference": order["reference"],
                         "userId": uid, "amountKopecks": order["price"]},
            )
            db.execute("INSERT INTO payments(transaction_id,kind,user_id,reference,order_id,email,"
                       "amount_kopecks,redirect,status,processed_at,created_at,updated_at) "
                       "VALUES(?,?,?,?,?,?,?,?,?,NULL,?,?)",
                       (created["transactionId"], "order", uid, reference, order["id"], buyer,
                        order["price"], created["redirect"], "pending", now, now))
    except PlategaError:
        return error(503, "payment_provider_unavailable", "Платёжный провайдер недоступен. Попробуйте позже.")
    except sqlite3.IntegrityError:
        return error(409, "payment_conflict", "Транзакция уже зарегистрирована. Обновите страницу.")
    return {"pending": True, "duplicate": False, "redirect": created["redirect"],
            "transactionId": created["transactionId"]}


def register_platega(app, settings, current_user) -> None:
    """Real-payment routes: order checkout, payment status polling, webhook."""

    @app.post("/api/orders/{order_id}/pay")
    async def pay_order(order_id: str, request: Request):
        if not settings.platega_enabled:
            return error(404, "not_found", "Маршрут не найден.")
        user = current_user(request)
        if not user:
            return error(401, "authentication_required", "Необходимо войти.")
        with closing(connect(settings.database_path)) as db:
            order = db.execute("SELECT * FROM demo_orders WHERE id=? AND user_id=?",
                               (order_id, user["telegram_id"])).fetchone()
        if not order:
            return error(404, "order_not_found", "Заказ не найден.")
        return start_order_payment(settings, user["telegram_id"], order)

    @app.get("/api/payments/{transaction_id}")
    async def payment_status(transaction_id: str, request: Request):
        if not settings.platega_enabled:
            return error(404, "not_found", "Маршрут не найден.")
        user = current_user(request)
        if not user:
            return error(401, "authentication_required", "Необходимо войти.")
        with closing(connect(settings.database_path)) as db:
            record = db.execute("SELECT * FROM payments WHERE transaction_id=?", (transaction_id,)).fetchone()
        if not record or (record["user_id"] != user["telegram_id"] and user["telegram_id"] not in settings.admin_ids):
            return error(404, "payment_not_found", "Платёж не найден.")
        if record["status"] == "pending":
            # Polling re-reads the provider status, so a payment completes even
            # when every webhook attempt failed.
            try:
                data = build_client(settings).get_transaction(transaction_id)
            except PlategaError:
                return error(503, "status_unavailable", "Платёжный провайдер недоступен; статус обновится позже.")
            with transaction(settings.database_path) as db:
                fresh = db.execute("SELECT * FROM payments WHERE transaction_id=?", (transaction_id,)).fetchone()
                if fresh:
                    apply_payment_status(db, settings, fresh, data, int(time.time()))
                    record = db.execute("SELECT * FROM payments WHERE transaction_id=?", (transaction_id,)).fetchone()
        return {"status": record["status"], "kind": record["kind"], "amountKopecks": record["amount_kopecks"],
                "redirect": record["redirect"], "createdAt": iso(record["created_at"])}

    @app.post(WEBHOOK_PATH)
    async def webhook(request: Request):
        """Platega callback: verify headers, re-read status, apply idempotently."""
        if not settings.platega_enabled:
            return error(404, "not_found", "Маршрут не найден.")
        merchant_id = request.headers.get("X-MerchantId", "")
        secret = request.headers.get("X-Secret", "")
        if not (secrets.compare_digest(merchant_id.encode(), settings.platega_merchant_id.encode())
                and secrets.compare_digest(secret.encode(), settings.platega_secret.encode())):
            return error(401, "webhook_unauthorized", "Проверка подписи вебхука не пройдена.")
        body = await limited_json(request)
        transaction_id = body.get("id") if isinstance(body, dict) else None
        if not isinstance(transaction_id, str) or not transaction_id or len(transaction_id) > 64:
            return error(400, "webhook_invalid", "Некорректное уведомление.")
        with closing(connect(settings.database_path)) as db:
            record = db.execute("SELECT * FROM payments WHERE transaction_id=?", (transaction_id,)).fetchone()
        if not record:
            return {"ok": True}
        try:
            data = build_client(settings).get_transaction(transaction_id)
        except PlategaError:
            # Non-200 asks the provider to retry; status is applied only after
            # a verified re-read from the API.
            return error(503, "status_unavailable", "Не удалось перепроверить статус транзакции.")
        merged = dict(data)
        callback_status = str(body.get("status") or "").upper()
        if callback_status in ("PARTIALLY_REFUNDED", "DISPUTED") and data.get("status") == "CONFIRMED":
            merged["status"] = callback_status
        with transaction(settings.database_path) as db:
            fresh = db.execute("SELECT * FROM payments WHERE transaction_id=?", (transaction_id,)).fetchone()
            if not fresh:
                return {"ok": True}
            final = apply_payment_status(db, settings, fresh, merged, int(time.time()))
        return {"ok": True, "status": final}
