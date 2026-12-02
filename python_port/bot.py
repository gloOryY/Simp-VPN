"""Telegram bot for the H1Cloud Python port; no real VPN or payments."""
from __future__ import annotations

import asyncio
import json
import logging
import re
import sqlite3
import time
import uuid
from contextlib import closing
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

logger = logging.getLogger("h1-bot")


def call_telegram(token: str, method: str, body: dict) -> dict | None:
    """Return a Telegram response or None for unknown outcome. Never log URLs."""
    url = f"https://api.telegram.org/bot{token}/{method}"
    request = Request(url, data=json.dumps(body).encode(), headers={"Content-Type": "application/json"}, method="POST")
    try:
        try:
            response = urlopen(request, timeout=20)
        except HTTPError as exc:
            response = exc
        with response:
            content = response.read(1024 * 1024 + 1)
        if len(content) > 1024 * 1024: return None
        result = json.loads(content)
        return result if isinstance(result, dict) and isinstance(result.get("ok"), bool) else None
    except (URLError, TimeoutError, ValueError, OSError):
        return None


def reply_for(message: dict, public_origin: str) -> tuple[int, str, dict | None] | None:
    chat, sender, text = message.get("chat"), message.get("from"), message.get("text")
    if not isinstance(chat, dict) or not isinstance(sender, dict) or chat.get("type") != "private": return None
    chat_id = chat.get("id")
    if type(chat_id) is not int or chat_id != sender.get("id") or not isinstance(text, str): return None
    command = text.strip().split(maxsplit=1)[0].split("@", 1)[0].lower() if text.strip() else ""
    button = {"inline_keyboard": [[{"text": "Открыть мини-приложение", "web_app": {"url": public_origin}}]]}
    if command in ("/start", "/app"):
        return chat_id, "Simpsons VPN: приложение в разработке. Реальный VPN не подключён; оплата — платежными Platega через Mini App.", button
    if command == "/help":
        return chat_id, ("Команды: /start, /app, /status, /help, /docs, /stopads, /ads, /reminders_off, /reminders_on.\n"
                         "Тарифы и заказ — в мини-приложении. Поддержка:qwertyresgs@tutamail.com."), None
    if command == "/docs":
        return chat_id, (
            "Документы сервиса:\n"
            "Политика конфиденциальности: https://telegra.ph/Politika-konfidencialnosti-08-01-83\n"
            "Пользовательское соглашение: https://telegra.ph/Polzovatelskoe-saglashenie-08-01-39\n"
            "Поддержка: qwertyresgs@tutamail.com"), None
    return chat_id, "Эта функция пока не перенесена. Используйте /help.", None


def record_referral_claim(database_path: Path, message: dict) -> None:
    from python_port.app import connect
    chat, sender, text = message.get("chat"), message.get("from"), message.get("text")
    if not isinstance(chat, dict) or not isinstance(sender, dict) or not isinstance(text, str): return
    chat_id = chat.get("id")
    if chat.get("type") != "private" or type(chat_id) is not int or chat_id != sender.get("id"): return
    match = re.fullmatch(r"/start(?:@[A-Za-z0-9_]+)?\s+ref([a-f0-9]{18})", text.strip())
    if not match: return
    try:
        with closing(connect(database_path)) as db, db:
            db.execute("BEGIN IMMEDIATE")
            exists = db.execute("SELECT 1 FROM users WHERE telegram_id=?", (str(chat_id),)).fetchone()
            ref = db.execute("SELECT user_id FROM referral_codes WHERE code=?", (match[1],)).fetchone()
            if not exists and ref and ref["user_id"] != str(chat_id):
                db.execute("INSERT OR IGNORE INTO referral_claims(telegram_id,code,created_at) VALUES(?,?,?)", (str(chat_id), match[1], int(time.time())))
    except sqlite3.Error:
        logger.warning("Could not save referral claim.")


def process_message(database_path: Path, message: dict, origin: str, admin_ids: frozenset[str]) -> tuple[int, str, dict | None] | None:
    from python_port.features import transaction
    chat, sender = message.get("chat"), message.get("from")
    if not isinstance(chat, dict) or not isinstance(sender, dict): return None
    chat_id = chat.get("id")
    if chat.get("type") != "private" or type(chat_id) is not int or chat_id != sender.get("id"): return None
    uid, now = str(chat_id), int(time.time())
    text = message.get("text") if isinstance(message.get("text"), str) else ""
    command = text.strip().split(maxsplit=1)[0].split("@",1)[0].lower() if text.strip() else ""
    is_admin = uid in admin_ids
    record_referral_claim(database_path, message)
    with transaction(database_path) as db:
        db.execute("INSERT INTO bot_chats(telegram_id,created_at,updated_at) VALUES(?,?,?) ON CONFLICT(telegram_id) DO UPDATE SET blocked=0,updated_at=excluded.updated_at", (uid,now,now))
        if command == '/lifetime_done':
            if not is_admin: return chat_id, 'Команда недоступна.', None
            parts = text.strip().split()
            if len(parts) != 2 or not re.fullmatch(r'NL-[A-F0-9]{12}', parts[1]):
                return chat_id, 'Укажите номер демо-заказа: /lifetime_done NL-...', None
            changed = db.execute("UPDATE demo_orders SET status='manual_completed',completed_at=? WHERE reference=? AND plan_code='lifetime' AND status='manual_required'", (now,parts[1])).rowcount
            if not changed: return chat_id, 'Ожидающий демо-заказ не найден или уже обработан.', None
            db.execute("INSERT INTO audit_events VALUES(?,?,?,?,?)", (uuid.uuid4().hex,uid,'demo_lifetime_manual_completed',parts[1],now))
            return chat_id, 'Заказ отмечен обработанным. Реальный VPN не подключён; оплата — через платежные Platega.', None
        if command == '/lifetime_orders':
            if not is_admin: return chat_id, 'Команда недоступна.', None
            rows = db.execute("SELECT reference,user_id FROM demo_orders WHERE plan_code='lifetime' AND status='manual_required' ORDER BY created_at DESC LIMIT 20").fetchall()
            if not rows: return chat_id, 'Демо-заказов «Навсегда» в ожидании нет.', None
            return chat_id, 'Демо-заказы на ручную обработку (последние 20):\n' + '\n'.join(f"{r['reference']} — клиент {r['user_id']}" for r in rows), None
        if command in ("/add_lifetime", "/добавитьтарифнавсегда"):
            if not is_admin: return chat_id, "Команда недоступна.", None
            parts = text.strip().split()
            if len(parts) != 2 or not re.fullmatch(r"[1-9][0-9]{0,3}", parts[1]) or int(parts[1]) > 1000:
                return chat_id, "Укажите количество от 1 до 1000: /add_lifetime 1", None
            if type(message.get('message_id')) is not int or message['message_id'] <= 0:
                return chat_id, "Не удалось проверить сообщение. Отправьте команду заново.", None
            quantity = int(parts[1])
            inserted = db.execute("INSERT OR IGNORE INTO inventory_commands VALUES(?,?,?,?)", (uid,message['message_id'],quantity,now)).rowcount
            if inserted:
                db.execute("INSERT INTO plan_inventory(plan_code,available) VALUES('lifetime',?) ON CONFLICT(plan_code) DO UPDATE SET available=available+excluded.available", (quantity,))
                db.execute("INSERT INTO audit_events VALUES(?,?,?,?,?)", (uuid.uuid4().hex,uid,'lifetime_stock_added',str(quantity),now))
            available = db.execute("SELECT available FROM plan_inventory WHERE plan_code='lifetime'").fetchone()
            return chat_id, f"Тариф «Навсегда»: в наличии {available['available'] if available else 0}. " + ("Добавлено." if inserted else "Команда уже обработана.") + " Реальная выдача VPN-доступа не подключена; оплата — через платежные Platega.", None
        if command in ("/ads", "/stopads", "/reminders_on", "/reminders_off"):
            is_ads = command in ("/ads", "/stopads")
            enabled = command in ("/ads", "/reminders_on")
            field = "ads_enabled" if is_ads else "reminders_enabled"
            db.execute(f"UPDATE bot_chats SET {field}=?,updated_at=? WHERE telegram_id=?", (int(enabled),now,uid))
            return chat_id, ("Рекламные сообщения " if is_ads else "Напоминания ") + ("включены." if enabled else "отключены."), None
        if command in ("/broadcast", "/broadcast_cancel", "/broadcast_confirm", "/broadcast_status"):
            if not is_admin: return chat_id,"Команда недоступна.",None
            if command == "/broadcast":
                db.execute("INSERT INTO bot_drafts(admin_id,source_chat,source_message,created_at) VALUES(?,?,NULL,?) ON CONFLICT(admin_id) DO UPDATE SET source_chat=excluded.source_chat,source_message=NULL,created_at=excluded.created_at", (uid,uid,now))
                return chat_id,"Отправьте текст, фото, видео или документ. Подтвердите рассылку командой /broadcast_confirm или отмените /broadcast_cancel.",None
            if command == "/broadcast_cancel":
                db.execute("DELETE FROM bot_drafts WHERE admin_id=?", (uid,))
                return chat_id,"Черновик удалён. Запущенные рассылки не отменены.",None
            if command == "/broadcast_status":
                last = db.execute("SELECT id FROM bot_broadcasts WHERE admin_id=? ORDER BY rowid DESC LIMIT 1", (uid,)).fetchone()
                if not last: return chat_id,"Рассылок пока нет.",None
                counts = {x["status"]:x["n"] for x in db.execute("SELECT status,count(*) n FROM bot_deliveries WHERE broadcast_id=? GROUP BY status", (last["id"],)).fetchall()}
                return chat_id, f"Последняя рассылка: в очереди {counts.get('pending',0)}, отправлено {counts.get('sent',0)}, пропущено {counts.get('skipped',0)}, ошибок {counts.get('failed',0)}, результат не определён {counts.get('sending',0)}.", None
            draft = db.execute("SELECT * FROM bot_drafts WHERE admin_id=?", (uid,)).fetchone()
            if not draft or not draft["source_message"]: return chat_id,"Нет подготовленного сообщения для рассылки.",None
            broadcast_id = uuid.uuid4().hex
            inserted = db.execute("INSERT OR IGNORE INTO bot_broadcasts VALUES(?,?,?,?,?)", (broadcast_id,uid,draft["source_chat"],draft["source_message"],now)).rowcount
            db.execute("DELETE FROM bot_drafts WHERE admin_id=?", (uid,))
            if not inserted: return chat_id,"Сообщение уже использовано для рассылки.",None
            chats = db.execute("SELECT telegram_id FROM bot_chats WHERE ads_enabled=1 AND blocked=0").fetchall()
            for dest in chats:
                dest_id = dest["telegram_id"]
                db.execute("INSERT INTO bot_deliveries(id,delivery_key,telegram_id,kind,broadcast_id,available_at) VALUES(?,?,?,?,?,?)", (uuid.uuid4().hex, f"broadcast:{broadcast_id}:{dest_id}",dest_id,"broadcast",broadcast_id,now))
            return chat_id,f"Рассылка поставлена в очередь: {len(chats)} чатов. Результаты: /broadcast_status.",None
        if is_admin and not command.startswith("/"):
            draft = db.execute("SELECT 1 FROM bot_drafts WHERE admin_id=?", (uid,)).fetchone()
            if draft:
                if message.get("media_group_id"): return chat_id,"Альбомы не поддерживаются. Отправьте одно сообщение.",None
                if type(message.get("message_id")) is not int or not any(message.get(k) for k in ("text","photo","video","document")):
                    return chat_id,"Поддерживаются текст, фото, видео и документы.",None
                db.execute("UPDATE bot_drafts SET source_message=? WHERE admin_id=?", (message["message_id"],uid))
                return chat_id,"Черновик сохранён. Подтвердите /broadcast_confirm или отмените /broadcast_cancel.",None
        if command == "/status":
            ent = db.execute("SELECT status,expires_at FROM demo_entitlements WHERE user_id=?", (uid,)).fetchone()
            if not ent: return chat_id,"Подписки пока нет. Реальный VPN не подключён; оплата — через платежные Platega.",None
            status = "истекла" if ent["expires_at"] <= now else ent["status"]
            return chat_id,f"Демо-подписка: {status}. Реальный VPN не подключён.",None
    return reply_for(message,origin)


async def run_bot(settings) -> None:
    token,origin,database_path = settings.bot_token,settings.public_origin,settings.database_path
    if not token or not origin.startswith("https://"):
        logger.warning("Bot disabled: token or public HTTPS origin not configured.")
        return
    await asyncio.to_thread(call_telegram, token, "setMyCommands", {"commands":[{"command":"start","description":"Начало работы"},{"command":"app","description":"Открыть мини-апп"},{"command":"status","description":"Статус подписки"},{"command":"help","description":"Справка"},{"command":"docs","description":"Документы и поддержка"},{"command":"stopads","description":"Отключить рекламу"},{"command":"ads","description":"Включить рекламу"},{"command":"reminders_off","description":"Выключить напоминания"},{"command":"reminders_on","description":"Включить напоминания"}]})
    await asyncio.to_thread(call_telegram, token, "setChatMenuButton", {"menu_button":{"type":"web_app","text":"Simpsons VPN","web_app":{"url":origin}}})
    offset = 0
    logger.warning("Experimental bot: use exactly one instance per token; real VPN and payments are not connected.")
    while True:
        result = await asyncio.to_thread(call_telegram, token, "getUpdates", {"offset": offset, "timeout": 10, "allowed_updates": ["message"]})
        if not result or result.get("ok") is not True or not isinstance(result.get("result"), list):
            await asyncio.sleep(3); continue
        for update in result["result"]:
            if not isinstance(update, dict) or type(update.get("update_id")) is not int: continue
            offset = max(offset, update["update_id"] + 1)
            message = update.get("message")
            if not isinstance(message, dict): continue
            try:
                response = await asyncio.to_thread(process_message,database_path,message,origin,settings.admin_ids)
                if response:
                    chat_id, text, keyboard = response
                    payload = {"chat_id":chat_id,"text":text}
                    if keyboard: payload["reply_markup"] = keyboard
                    await asyncio.to_thread(call_telegram,token,"sendMessage",payload)
            except Exception:
                logger.warning("Could not process one bot update.")
        if not result["result"]: await asyncio.sleep(0.2)
