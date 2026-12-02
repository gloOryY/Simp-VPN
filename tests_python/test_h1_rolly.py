import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from test_h1_app import init_data

from python_port.app import Settings, create_app
from python_port.rolly import (
    TOPUP_MAX_KOPECKS, TOPUP_MIN_KOPECKS, RollyClient, WEBHOOK_PATH, verify_webhook_signature,
)

TOKEN = "12345:test-token-not-real"
ORIGIN = "http://testserver"


def make_settings(root: Path, **overrides) -> Settings:
    params = dict(
        rolly_enabled=True,
        rolly_api_key="rpk_test",
        rolly_signing_secret="sign-secret",
        rolly_base_url="https://rollypay.io",
    )
    params.update(overrides)
    settings = Settings(
        ORIGIN, root / "data" / "db.sqlite3", root / "static", TOKEN,
        **params,
    )
    return settings


def sign_body(body: bytes, timestamp: str, secret: str) -> str:
    import hashlib
    import hmac
    return hmac.new(secret.encode(), f"{timestamp}.".encode() + body, hashlib.sha256).hexdigest()


class RollyRoutesTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        (self.root / "static").mkdir()
        (self.root / "static" / "index.html").write_text("hello", encoding="utf-8")
        self.settings = make_settings(self.root, local_insecure=True, demo_enabled=True)
        self.client = TestClient(create_app(self.settings), base_url=ORIGIN)

    def tearDown(self):
        self.client.close()
        self.temp.cleanup()

    def auth(self):
        self.client.post("/api/auth/telegram", json={"initData": init_data(4242)}, headers={"Origin": ORIGIN})

    def test_config_exposes_payment_enabled(self):
        config = self.client.get("/api/config").json()
        self.assertTrue(config["paymentEnabled"])
        self.assertEqual(config["topupMinKopecks"], TOPUP_MIN_KOPECKS)
        self.assertEqual(config["topupMaxKopecks"], TOPUP_MAX_KOPECKS)

    def test_topup_limits_enforced_against_provider_cap(self):
        self.auth()
        headers = {"Origin": ORIGIN, "Idempotency-Key": "a1234567890abcdef"}
        self.assertEqual(self.client.post("/api/balance/topup", json={
            "amountKopecks": TOPUP_MAX_KOPECKS + 1},
            headers=headers).status_code, 400)
        self.assertEqual(self.client.post("/api/balance/topup", json={
            "amountKopecks": TOPUP_MIN_KOPECKS - 100},
            headers=headers).status_code, 400)

    def test_topup_creates_transaction_with_buyer_email(self):
        self.auth()
        headers = {"Origin": ORIGIN, "Idempotency-Key": "rolly-key-0000001"}
        with patch("python_port.rolly.RollyClient.create_payment", return_value={
            "transactionId": "tx-r1", "redirect": "https://rollypay.example/pay", "status": "created",
        }) as create:
            response = self.client.post("/api/balance/topup", json={
                "amountKopecks": 100_000}, headers=headers)
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertTrue(body["pending"])
        self.assertEqual(body["transactionId"], "tx-r1")
        self.assertEqual(body["redirect"], "https://rollypay.example/pay")
        kwargs = create.call_args.kwargs
        # Telegram-shop fallback email, amount in kopecks, order id is the reference.
        self.assertEqual(kwargs["customer_id"], "4242@telegram.org")
        self.assertEqual(kwargs["order_id"], "topup:4242:rolly-key-0000001")
        self.assertEqual(kwargs["amount_kopecks"], 100_000)

    def test_webhook_signature_required_and_verified(self):
        payload = {"event_type": "payment.paid", "payment_id": "tx-r1", "status": "paid",
                   "amount": "1000.00", "payment_currency": "RUB"}
        body = json.dumps(payload).encode()
        timestamp = "1740000000"
        headers = {"X-Signature": sign_body(body, timestamp, "sign-secret"), "X-Timestamp": timestamp}
        # Unknown transaction: acknowledged, nothing to apply.
        with patch("python_port.rolly.RollyClient.get_payment", return_value={
                "status": "paid", "amount": "1000.00"}):
            response = self.client.post(WEBHOOK_PATH, content=body,
                                        headers={**headers, "Content-Type": "application/json"})
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.json()["ok"])
        # Wrong signature is rejected.
        bad = self.client.post(WEBHOOK_PATH, content=body,
                               headers={"X-Signature": "deadbeef", "X-Timestamp": timestamp,
                                        "Content-Type": "application/json"})
        self.assertEqual(bad.status_code, 401)

    def test_webhook_confirm_and_duplicate_callbacks_are_idempotent(self):
        self.auth()
        with patch("python_port.rolly.RollyClient.create_payment", return_value={
                "transactionId": "tx-r2", "redirect": "https://rollypay.example/pay", "status": "created"}):
            self.client.post("/api/balance/topup", json={
                "amountKopecks": 10_000},
                headers={"Origin": ORIGIN, "Idempotency-Key": "rolly-key-0000002"})
        with patch("python_port.rolly.RollyClient.get_payment", return_value={
                "status": "paid", "amount": "100.00"}):
            payload = {"event_type": "payment.paid", "payment_id": "tx-r2", "status": "paid",
                       "amount": "100.00", "payment_currency": "RUB"}
            body = json.dumps(payload).encode()
            timestamp = "1740000000"
            headers = {"X-Signature": sign_body(body, timestamp, "sign-secret"),
                       "X-Timestamp": timestamp, "Content-Type": "application/json"}
            first = self.client.post(WEBHOOK_PATH, content=body, headers=headers)
            second = self.client.post(WEBHOOK_PATH, content=body, headers=headers)
        self.assertEqual(first.status_code, 200)
        self.assertEqual(second.status_code, 200)
        self.assertEqual(first.json()["status"], "confirmed")
        balance = self.client.get("/api/balance", headers={"Origin": ORIGIN}).json()
        self.assertEqual(balance["amountKopecks"], 10_000)
        # Balance is credited once, not per duplicate callback.
        self.assertEqual(balance["transactions"][0]["amountKopecks"], 10_000)

    def test_webhook_amount_mismatch_does_not_credit(self):
        self.auth()
        with patch("python_port.rolly.RollyClient.create_payment", return_value={
                "transactionId": "tx-r3", "redirect": "https://rollypay.example/pay", "status": "created"}):
            self.client.post("/api/balance/topup", json={
                "amountKopecks": 10_000},
                headers={"Origin": ORIGIN, "Idempotency-Key": "rolly-key-0000003"})
        with patch("python_port.rolly.RollyClient.get_payment", return_value={
                "status": "paid", "amount": "999.00"}):
            payload = {"event_type": "payment.paid", "payment_id": "tx-r3", "status": "paid",
                       "amount": "999.00", "payment_currency": "RUB"}
            body = json.dumps(payload).encode()
            timestamp = "1740000000"
            headers = {"X-Signature": sign_body(body, timestamp, "sign-secret"),
                       "X-Timestamp": timestamp, "Content-Type": "application/json"}
            response = self.client.post(WEBHOOK_PATH, content=body, headers=headers)
        self.assertEqual(response.json()["status"], "amount_mismatch")
        balance = self.client.get("/api/balance", headers={"Origin": ORIGIN}).json()
        self.assertEqual(balance["amountKopecks"], 0)

    def test_disabled_rolly_keeps_routes_absent(self):
        settings = make_settings(self.root, rolly_enabled=False, local_insecure=True, demo_enabled=True)
        client = TestClient(create_app(settings), base_url=ORIGIN)
        try:
            # Whitelisted path with no route registered fails closed.
            self.assertEqual(client.post(WEBHOOK_PATH, json={"payment_id": "x", "status": "paid"}).status_code, 503)
            client.post("/api/auth/telegram", json={"initData": init_data(4242)}, headers={"Origin": ORIGIN})
            response = client.post("/api/balance/topup", json={
                "provider": "rolly", "amountKopecks": 10_000},
                headers={"Origin": ORIGIN, "Idempotency-Key": "rolly-key-0000005"})
            # No provider configured: falls back to the demo top-up ledger.
            self.assertEqual(response.status_code, 200)
            self.assertTrue(response.json()["demo"])
        finally:
            client.close()

    def test_verify_webhook_signature_helper(self):
        body = b'{"x":1}'
        self.assertTrue(verify_webhook_signature(body, "1", sign_body(body, "1", "s"), "s"))
        self.assertFalse(verify_webhook_signature(body, "1", sign_body(body, "1", "s"), "other"))
        self.assertFalse(verify_webhook_signature(body, "", "sig", "s"))


if __name__ == "__main__":
    unittest.main()
