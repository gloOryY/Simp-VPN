import hashlib
import hmac
import json
import tempfile
import time
import unittest
from pathlib import Path
from urllib.parse import urlencode

from fastapi.testclient import TestClient
from python_port.app import Settings, create_app

TOKEN = "12345:test-token-not-real"
ORIGIN = "https://app.example.test"


def init_data(user_id=42):
    fields = {"auth_date": str(int(time.time())), "user": json.dumps({"id": user_id, "first_name": "Тест"})}
    message = "\n".join(f"{key}={value}" for key, value in sorted(fields.items()))
    key = hmac.new(b"WebAppData", TOKEN.encode(), hashlib.sha256).digest()
    fields["hash"] = hmac.new(key, message.encode(), hashlib.sha256).hexdigest()
    return urlencode(fields)


class H1AppTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.static = self.root / "static"
        self.static.mkdir()
        (self.static / "index.html").write_text("hello", encoding="utf-8")
        self.settings = Settings(ORIGIN, self.root / "data" / "db.sqlite3", self.static, TOKEN)
        self.client = TestClient(create_app(self.settings), base_url=ORIGIN)

    def tearDown(self):
        self.client.close()
        self.temp.cleanup()

    def test_static_and_unsupported_api_fail_closed(self):
        # The Mini App root is now server-rendered in Python (no React bundle).
        root = self.client.get("/")
        self.assertEqual(root.status_code, 200)
        self.assertIn("Simpsons VPN", root.text)
        self.assertIn("app-shell", root.text)
        config = self.client.get("/api/config").json()
        # No payment provider is configured in this environment: the payment
        # button is not exposed and business endpoints stay closed.
        self.assertFalse(config["paymentEnabled"])
        response = self.client.get("/api/orders")
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.json()["error"]["code"], "not_implemented")
        # Without a payment provider and without demo mode, business endpoints
        # fail closed: unauthenticated requests get 401, and roulette (disabled
        # by default) reports the route as not found.
        self.assertEqual(self.client.get("/api/balance").status_code, 401)
        self.assertEqual(self.client.get("/api/roulette").status_code, 404)
        self.assertEqual(config["supportEmail"], "qwertyresgs@tutamail.com")
        self.assertIn("/docs/privacy", config["privacyUrl"])
        self.assertIn("/docs/terms", config["termsUrl"])
        self.assertFalse(config["rouletteEnabled"])
        response = self.client.get("/sub/test")
        self.assertEqual(response.status_code, 503)
        self.assertNotIn("vless://", response.text)

    def test_signed_login_persists_and_checks_session_and_origin(self):
        body = {"initData": init_data()}
        self.assertEqual(self.client.post("/api/auth/telegram", json=body, headers={"origin": "https://evil.test"}).status_code, 403)
        self.assertEqual(self.client.post("/api/auth/telegram", json={"initData": "tampered"}, headers={"origin": ORIGIN}).status_code, 401)
        self.assertEqual(self.client.get("/api/me").status_code, 401)
        login = self.client.post("/api/auth/telegram", json=body, headers={"origin": ORIGIN})
        self.assertEqual(login.status_code, 200)
        self.assertIn("HttpOnly", login.headers["set-cookie"])
        self.assertIn("Secure", login.headers["set-cookie"])
        self.assertNotIn(TOKEN, login.text)
        self.assertEqual(self.client.get("/api/me").json()["user"]["displayName"], "Тест")
        self.assertEqual(self.client.get("/api/me").json()["subscription"]["status"], "none")
        # A recreated app can read the same SQLite-backed session.
        other = TestClient(create_app(self.settings), base_url=ORIGIN)
        other.cookies.update(self.client.cookies)
        self.assertEqual(other.get("/api/me").status_code, 200)
        other.close()

    def test_login_rate_limit_and_permissions(self):
        self.assertEqual(self.settings.database_path.stat().st_mode & 0o777, 0o600)
        for _ in range(30):
            response = self.client.post("/api/auth/telegram", json={"initData":"invalid"}, headers={"origin": ORIGIN})
            self.assertEqual(response.status_code, 401)
        self.assertEqual(self.client.post("/api/auth/telegram", json={"initData":"invalid"}, headers={"origin": ORIGIN, "x-forwarded-for":"1.2.3.4"}).status_code, 429)

    def test_bot_cannot_be_enabled_without_token_or_https(self):
        with self.assertRaises(ValueError):
            create_app(Settings(ORIGIN, self.root / 'no-token', self.static, bot_enabled=True))
        with self.assertRaises(ValueError):
            create_app(Settings('http://localhost:8000', self.root / 'insecure-bot', self.static, TOKEN, local_insecure=True, bot_enabled=True))
        with self.assertRaises(ValueError):
            create_app(Settings(ORIGIN, self.root / 'bad-id', self.static, TOKEN, admin_ids=frozenset({'42oops'})))

    def test_reject_public_http_and_database_under_static(self):
        with self.assertRaises(ValueError):
            create_app(Settings("http://evil.test", self.root / "db", self.static, local_insecure=True))
        with self.assertRaises(ValueError):
            create_app(Settings(ORIGIN, self.static / "db", self.static))


if __name__ == "__main__":
    unittest.main()
