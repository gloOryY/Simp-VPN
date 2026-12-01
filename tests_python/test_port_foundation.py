import hashlib
import hmac
import json
import unittest
from datetime import datetime, timezone
from urllib.parse import urlencode
from zoneinfo import ZoneInfo

from python_port.domain import add_exact_days, can_transition_order, is_entitlement_expired, renewal_window, should_revoke_entitlement, transition_order
from python_port.telegram_auth import verify_init_data

TOKEN = "12345:test-token-not-real"
NOW = 1_800_000_000


def signed(fields, token=TOKEN):
    message = "\n".join(f"{key}={value}" for key, value in sorted(fields.items()))
    key = hmac.new(b"WebAppData", token.encode(), hashlib.sha256).digest()
    signature = hmac.new(key, message.encode(), hashlib.sha256).hexdigest()
    return urlencode({**fields, "hash": signature})


class DomainTests(unittest.TestCase):
    def test_exact_days_and_dst(self):
        start = datetime(2026, 3, 28, 12, tzinfo=ZoneInfo("Europe/Amsterdam"))
        self.assertEqual((add_exact_days(start, 30) - start.astimezone(timezone.utc)).total_seconds(), 30 * 86400)
        with self.assertRaises(ValueError):
            add_exact_days(start, True)
        with self.assertRaises(ValueError):
            add_exact_days(datetime(2026, 1, 1), 1)

    def test_renewal_expiry_and_transitions(self):
        now = datetime(2026, 5, 1, tzinfo=timezone.utc)
        future = datetime(2026, 5, 9, tzinfo=timezone.utc)
        start, end = renewal_window(future, now, 60)
        self.assertEqual(start, future)
        self.assertEqual(end, datetime(2026, 7, 8, tzinfo=timezone.utc))
        self.assertEqual(renewal_window(None, now, 1)[0], now)
        self.assertTrue(is_entitlement_expired(now, now))
        self.assertTrue(should_revoke_entitlement("expired", now, now))
        self.assertFalse(should_revoke_entitlement("active", now, now))
        self.assertTrue(can_transition_order("pending", "paid"))
        self.assertFalse(can_transition_order("cancelled", "paid"))
        with self.assertRaises(ValueError):
            transition_order("cancelled", "paid")


class TelegramTests(unittest.TestCase):
    def setUp(self):
        self.fields = {"auth_date": str(NOW - 60), "user": json.dumps({"id": 42, "first_name": "Тест"})}

    def test_signed_user_and_tampering(self):
        data = signed(self.fields)
        self.assertEqual(verify_init_data(data, TOKEN, now=NOW).id, 42)
        with self.assertRaisesRegex(ValueError, "bad_signature"):
            verify_init_data(data.replace("auth_date=1799999940", "auth_date=1799999939"), TOKEN, now=NOW)
        with self.assertRaisesRegex(ValueError, "bad_signature"):
            verify_init_data(data, "other-token", now=NOW)

    def test_duplicate_expired_future_and_missing_user(self):
        with self.assertRaisesRegex(ValueError, "duplicate_field"):
            verify_init_data(signed(self.fields) + "&auth_date=1", TOKEN, now=NOW)
        for date in (NOW - 86401, NOW + 301):
            with self.assertRaisesRegex(ValueError, "stale_auth_date"):
                verify_init_data(signed({**self.fields, "auth_date": str(date)}), TOKEN, now=NOW)
        with self.assertRaisesRegex(ValueError, "missing_user"):
            verify_init_data(signed({**self.fields, "user": '{"id":true,"first_name":"A"}'}), TOKEN, now=NOW)
        with self.assertRaisesRegex(ValueError, "missing_hash"):
            verify_init_data(urlencode(self.fields), TOKEN, now=NOW)


if __name__ == "__main__":
    unittest.main()
