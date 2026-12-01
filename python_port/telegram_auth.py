"""Verify Telegram Mini App initData for the experimental Python port.

This module is not connected to the application. Telegram authentication alone
is not sufficient for sessions, CSRF protection, or production readiness.
"""
import hashlib
import hmac
import json
import re
from dataclasses import dataclass
from urllib.parse import parse_qsl


@dataclass(frozen=True)
class TelegramUser:
    id: int
    first_name: str
    last_name: str | None = None
    username: str | None = None
    language_code: str | None = None


def verify_init_data(init_data: str, bot_token: str, *, now: int,
                     max_age_seconds: int = 86400, future_skew_seconds: int = 300) -> TelegramUser:
    """Return a verified user or raise ValueError; never log initData or token."""
    if not isinstance(init_data, str) or not init_data or len(init_data) > 8192:
        raise ValueError("malformed")
    if not isinstance(bot_token, str) or not bot_token:
        raise ValueError("token_missing")
    if type(now) is not int or type(max_age_seconds) is not int or max_age_seconds < 0 or type(future_skew_seconds) is not int or future_skew_seconds < 0:
        raise ValueError("invalid_verification_options")
    try:
        pairs = parse_qsl(init_data, keep_blank_values=True, strict_parsing=True, max_num_fields=100, errors="strict")
    except (ValueError, UnicodeError) as exc:
        raise ValueError("malformed") from exc
    params = dict(pairs)
    if len(params) != len(pairs):
        raise ValueError("duplicate_field")
    supplied = params.pop("hash", "")
    if not re.fullmatch(r"[0-9a-fA-F]{64}", supplied):
        raise ValueError("missing_hash")
    auth_date = params.get("auth_date", "")
    if not re.fullmatch(r"[0-9]{1,12}", auth_date) or int(auth_date) <= 0:
        raise ValueError("malformed")
    if int(auth_date) < now - max_age_seconds or int(auth_date) > now + future_skew_seconds:
        raise ValueError("stale_auth_date")
    check_string = "\n".join(f"{key}={value}" for key, value in sorted(params.items()))
    secret = hmac.new(b"WebAppData", bot_token.encode(), hashlib.sha256).digest()
    expected = hmac.new(secret, check_string.encode(), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected, supplied.lower()):
        raise ValueError("bad_signature")
    try:
        user = json.loads(params.get("user", ""))
    except (ValueError, TypeError) as exc:
        raise ValueError("malformed") from exc
    if not isinstance(user, dict) or type(user.get("id")) is not int or user["id"] <= 0 or not isinstance(user.get("first_name"), str) or not user["first_name"]:
        raise ValueError("missing_user")
    def optional(key: str) -> str | None:
        value = user.get(key)
        return value if isinstance(value, str) and value else None
    return TelegramUser(user["id"], user["first_name"], optional("last_name"), optional("username"), optional("language_code"))
