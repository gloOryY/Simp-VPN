"""Durable, rate-limited bot delivery. Ambiguous sends are never auto-retried."""
from __future__ import annotations

import asyncio
import json
import logging
import time
import uuid
from contextlib import closing

from python_port.app import connect
from python_port.bot import call_telegram
from python_port.features import DEFAULT_SETTINGS, transaction

logger = logging.getLogger("h1-delivery")


def notifications_enabled(settings) -> bool:
    """Bot notifications run in production payment mode and in explicit demo mode."""
    return bool(settings.demo_enabled or settings.platega_enabled or settings.rolly_enabled)


def enqueue_expiry_reminders(settings, now: int | None = None) -> int:
    """Queue at most one reminder per entitlement expiry, within its window."""
    if not notifications_enabled(settings):
        return 0
    now = int(time.time()) if now is None else now
    inserted = 0
    with transaction(settings.database_path) as db:
        rows = db.execute("""SELECT e.user_id,e.expires_at,p.settings FROM demo_entitlements e
          JOIN bot_chats c ON c.telegram_id=e.user_id
          LEFT JOIN profiles p ON p.user_id=e.user_id
          WHERE e.status='active' AND e.expires_at>? AND e.expires_at<=? AND c.blocked=0
          AND NOT EXISTS (SELECT 1 FROM bot_deliveries d
            WHERE d.delivery_key='expiry:' || e.user_id || ':' || e.expires_at)""", (now, now + 30 * 86400)).fetchall()
        for row in rows:
            uid = row['user_id']
            # Demo mode restricts remote reminders to configured admins; in
            # production payment mode every subscribed user is notified.
            if settings.demo_enabled and not settings.local_insecure and uid not in settings.admin_ids:
                continue
            try:
                prefs = json.loads(row['settings']) if row['settings'] else DEFAULT_SETTINGS
                days = prefs.get('expiryDays', 3)
                if prefs.get('expiryReminder') is not True or type(days) is not int or not 1 <= days <= 30:
                    continue
            except (ValueError, TypeError, AttributeError):
                continue
            if row['expires_at'] - now > days * 86400:
                continue
            inserted += db.execute("INSERT OR IGNORE INTO bot_deliveries(id,delivery_key,telegram_id,kind,available_at) VALUES(?,?,?,?,?)",
                (uuid.uuid4().hex, f"expiry:{uid}:{row['expires_at']}", uid, 'expiry', now)).rowcount
    return inserted


def process_one(settings, sender=call_telegram, now: int | None = None) -> bool:
    now = int(time.time()) if now is None else now
    with transaction(settings.database_path) as db:
        item = db.execute("SELECT * FROM bot_deliveries WHERE status='pending' AND available_at<=? ORDER BY available_at,rowid LIMIT 1", (now,)).fetchone()
        if not item: return False
        db.execute("UPDATE bot_deliveries SET status='sending' WHERE id=? AND status='pending'", (item["id"],))
        chat = db.execute("SELECT * FROM bot_chats WHERE telegram_id=?", (item["telegram_id"],)).fetchone()
        profile = db.execute("SELECT settings FROM profiles WHERE user_id=?", (item["telegram_id"],)).fetchone()
        try:
            prefs = json.loads(profile["settings"]) if profile else DEFAULT_SETTINGS
            if not isinstance(prefs, dict): prefs = {"promos": False, "expiryReminder": False}
        except (ValueError, TypeError):
            prefs = {"promos": False, "expiryReminder": False}
        skip = not chat or bool(chat["blocked"])
        # In demo mode, remote event deliveries go only to configured admins; in
        # production payment mode the notification targets the real user.
        if item["kind"] in ("provisioning", "roulette", "expiry", "low_balance") and settings.demo_enabled and not settings.local_insecure:
            skip = skip or item["telegram_id"] not in settings.admin_ids
        payload = None
        if not skip and item["kind"] == "broadcast":
            skip = not chat["ads_enabled"] or prefs.get("promos", True) is not True
            broadcast = db.execute("SELECT source_chat,source_message FROM bot_broadcasts WHERE id=?", (item["broadcast_id"],)).fetchone()
            if not broadcast:
                db.execute("UPDATE bot_deliveries SET status='failed',last_error='source_missing',finished_at=? WHERE id=?", (now,item["id"]))
                return True
            payload = {"chat_id":item["telegram_id"],"from_chat_id":broadcast["source_chat"],"message_id":broadcast["source_message"]}
            method = "copyMessage"
        elif not skip and item["kind"] == "provisioning":
            skip = not notifications_enabled(settings)
            failed = item["delivery_key"].endswith(":provisioning_failed")
            text = "Заказ обработан с ошибкой. Откройте приложение для повтора." if failed else "Заказ обработан."
            payload = {"chat_id":item["telegram_id"],"text":text,"reply_markup":{"inline_keyboard":[[{"text":"Открыть мини-апп","web_app":{"url":settings.public_origin}}]]}}
            method = "sendMessage"
        elif not skip and item["kind"] == "roulette":
            latest = db.execute("SELECT id FROM demo_spins WHERE user_id=? ORDER BY created_at DESC,rowid DESC LIMIT 1", (item["telegram_id"],)).fetchone()
            skip = not notifications_enabled(settings) or not settings.roulette_enabled or not chat["reminders_enabled"] or not latest or latest["id"] != item["spin_id"]
            payload = {"chat_id":item["telegram_id"],"text":"🎰 Доступна бесплатная прокрутка рулетки! Откройте мини-апп.","reply_markup":{"inline_keyboard":[[{"text":"Открыть мини-апп","web_app":{"url":settings.public_origin}}]]}}
            method = "sendMessage"
        elif not skip and item["kind"] == "manual_lifetime":
            order = db.execute("""SELECT o.reference,o.user_id,o.status,u.display_name,u.username FROM demo_orders o
              LEFT JOIN users u ON u.telegram_id=o.user_id WHERE o.id=? AND o.plan_code='lifetime'""", (item['spin_id'],)).fetchone()
            skip = (not notifications_enabled(settings) or item['telegram_id'] not in settings.fulfillment_targets
                    or not order or order['status'] != 'manual_required')
            if not skip:
                buyer = order['user_id']
                if order['username']:
                    buyer_link = f"https://t.me/{order['username']}"
                else:
                    buyer_link = f"tg://user?id={buyer}"
                payload = {"chat_id":item['telegram_id'], "text":(
                    f"Пользователь купил подписку «Навсегда» (заказ {order['reference']}).\n"
                    f"Покупатель: {order['display_name'] or buyer} — {buyer_link} (ID {buyer}).\n"
                    f"Создайте ссылку для happ и выдайте доступ вручную.")}
                method = "sendMessage"
        elif not skip and item["kind"] == "expiry":
            ent = db.execute("SELECT expires_at,status FROM demo_entitlements WHERE user_id=?", (item["telegram_id"],)).fetchone()
            days = prefs.get('expiryDays', 3)
            expected = f"expiry:{item['telegram_id']}:{ent['expires_at']}" if ent else ''
            skip = (not notifications_enabled(settings) or prefs.get('expiryReminder', True) is not True
                    or type(days) is not int or not 1 <= days <= 30 or not ent
                    or ent['status'] != 'active' or ent['expires_at'] <= now
                    or ent['expires_at'] - now > days * 86400 or item['delivery_key'] != expected)
            payload = {"chat_id":item["telegram_id"],"text":"Подписка скоро закончится. Обновите подписку в мини-приложении."}
            method = "sendMessage"
        elif not skip and item["kind"] == "low_balance":
            balance = db.execute("SELECT coalesce(sum(amount),0) FROM demo_transactions WHERE user_id=?", (item["telegram_id"],)).fetchone()[0]
            # Warn only if a purchase leaves less than the least expensive demo plan.
            from python_port.orders import PLANS
            minimum = min(plan[2] for plan in PLANS.values())
            skip = not notifications_enabled(settings) or prefs.get('lowBalance', False) is not True or balance >= minimum
            payload = {"chat_id":item["telegram_id"],"text":"Баланса меньше стоимости самого дешёвого тарифа. Пополните баланс в мини-приложении."}
            method = "sendMessage"
        elif not skip:
            db.execute("UPDATE bot_deliveries SET status='failed',last_error='unknown_kind',finished_at=? WHERE id=?", (now,item["id"]))
            return True
        if skip:
            db.execute("UPDATE bot_deliveries SET status='skipped',finished_at=? WHERE id=?", (now,item["id"]))
            return True
    # Outside the transaction: Telegram can be slow and the remote outcome may be unknown.
    try:
        response = sender(settings.bot_token, method, payload)
    except Exception:
        response = None
    with transaction(settings.database_path) as db:
        if response and response.get("ok") is True:
            db.execute("UPDATE bot_deliveries SET status='sent',finished_at=? WHERE id=? AND status='sending'", (now,item["id"]))
        elif response and response.get("error_code") == 429:
            params = response.get("parameters")
            delay = params.get("retry_after", 30) if isinstance(params,dict) else 30
            delay = min(max(delay,1),86400) if type(delay) is int else 30
            db.execute("UPDATE bot_deliveries SET status='pending',available_at=?,last_error='rate_limited' WHERE id=? AND status='sending'", (now+delay,item["id"]))
        else:
            db.execute("UPDATE bot_deliveries SET status='failed',last_error='delivery_unknown_or_failed',finished_at=? WHERE id=? AND status='sending'", (now,item["id"]))
            if response and response.get("error_code") == 403:
                db.execute("UPDATE bot_chats SET blocked=1,updated_at=? WHERE telegram_id=?", (now,item["telegram_id"]))
    return True


async def run_deliveries(settings) -> None:
    if not settings.bot_token or not settings.public_origin.startswith("https://"): return
    # One application process per token; every job is atomically claimed in SQLite.
    next_scan = 0.0
    while True:
        try:
            if time.monotonic() >= next_scan:
                await asyncio.to_thread(enqueue_expiry_reminders, settings)
                next_scan = time.monotonic() + 60
            worked = await asyncio.to_thread(process_one,settings)
        except Exception:
            logger.warning("Delivery worker iteration failed; retrying without message data.")
            next_scan = time.monotonic() + 60
            worked = False
        await asyncio.sleep(0.25 if worked else 1)
