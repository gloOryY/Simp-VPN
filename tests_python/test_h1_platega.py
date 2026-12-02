import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from test_h1_app import init_data

from python_port.app import Settings, create_app
from python_port.platega import (
    TOPUP_MAX_KOPECKS, TOPUP_MIN_KOPECKS, PlategaClient, WEBHOOK_PATH,
)

TOKEN = "12345:test-token-not-real"
ORIGIN = "http://testserver"


def make_settings(root: Path, **overrides) -> Settings:
    params = dict(
        platega_enabled=True,
        platega_merchant_id="merchant-1",
        platega_secret="s3cret",
        platega_base_url="https://app.platega.io",
    )
    params.update(overrides)
    settings = Settings(
        ORIGIN, root / "data" / "db.sqlite3", root / "static", TOKEN,
        **params,
    )
    return settings


class PlategaRoutesTests(unittest.TestCase):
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

    def test_config_exposes_limits_and_documents(self):
        config = self.client.get("/api/config").json()
        self.assertTrue(config["paymentEnabled"])
        self.assertEqual(config["topupMinKopecks"], TOPUP_MIN_KOPECKS)
        self.assertEqual(config["topupMaxKopecks"], TOPUP_MAX_KOPECKS)
        self.assertEqual(config["privacyUrl"], "/docs/privacy")
        self.assertEqual(config["termsUrl"], "/docs/terms")

    def test_topup_limits_enforced_against_provider_cap(self):
        self.auth()
        headers = {"Origin": ORIGIN,
                   "Idempotency-Key": "a1234567890abcdef"}
        self.assertEqual(self.client.post("/api/balance/topup", json={
            "provider": "platega", "amountKopecks": TOPUP_MAX_KOPECKS + 1},
            headers=headers).status_code, 400)
        self.assertEqual(self.client.post("/api/balance/topup", json={
            "provider": "platega", "amountKopecks": TOPUP_MIN_KOPECKS - 100},
            headers=headers).status_code, 400)

    def test_topup_creates_transaction_and_rejects_foreign_origin(self):
        self.auth()
        headers = {"Origin": ORIGIN, "Idempotency-Key": "topup-key-0000001"}
        with patch("python_port.platega.PlategaClient.create_transaction", return_value={
            "transactionId": "tx-1", "redirect": "https://pay.example/form", "status": "PENDING",
        }) as create:
            response = self.client.post("/api/balance/topup", json={
                "provider": "platega", "amountKopecks": 100_000}, headers=headers)
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertTrue(body["pending"])
        self.assertEqual(body["transactionId"], "tx-1")
        self.assertEqual(body["redirect"], "https://pay.example/form")
        kwargs = create.call_args.kwargs
        # Telegram-shop fallback email, amount in kopecks.
        self.assertEqual(kwargs["user_email"], "4242@telegram.org")
        self.assertEqual(kwargs["user_id"], "4242")
        self.assertEqual(kwargs["amount_kopecks"], 100_000)

    def test_webhook_ignored_by_origin_gate_and_verifies_signature(self):
        payload = {"id": "tx-1", "status": "CONFIRMED"}
        # No Origin header at all: webhook must pass the origin gate.
        with patch("python_port.platega.PlategaClient.get_transaction", return_value={
                "status": "CONFIRMED", "paymentDetails": {"amount": 1000}}):
            response = self.client.post(WEBHOOK_PATH, json=payload,
                                        headers={"X-MerchantId": "merchant-1", "X-Secret": "s3cret"})
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.json()["ok"])  # unknown transaction: acknowledged, nothing to apply
        bad = self.client.post(WEBHOOK_PATH, json=payload,
                               headers={"X-MerchantId": "merchant-1", "X-Secret": "wrong"})
        self.assertEqual(bad.status_code, 401)

    def test_webhook_confirm_and_duplicate_callbacks_are_idempotent(self):
        self.auth()
        with patch("python_port.platega.PlategaClient.create_transaction", return_value={
                "transactionId": "tx-2", "redirect": "https://pay.example/form", "status": "PENDING"}):
            self.client.post("/api/balance/topup", json={
                "provider": "platega", "amountKopecks": 10_000},
                headers={"Origin": ORIGIN, "Idempotency-Key": "topup-key-0000002"})
        with patch("python_port.platega.PlategaClient.get_transaction", return_value={
                "status": "CONFIRMED", "paymentDetails": {"amount": 100}}):
            headers = {"X-MerchantId": "merchant-1", "X-Secret": "s3cret"}
            first = self.client.post(WEBHOOK_PATH, json={"id": "tx-2", "status": "CONFIRMED"}, headers=headers)
            # Duplicate delivery from the provider (retries) must be a no-op.
            second = self.client.post(WEBHOOK_PATH, json={"id": "tx-2", "status": "CONFIRMED"}, headers=headers)
        self.assertEqual(first.status_code, 200)
        self.assertEqual(second.status_code, 200)
        self.assertEqual(first.json()["status"], "confirmed")
        balance = self.client.get("/api/balance", headers={"Origin": ORIGIN}).json()
        self.assertEqual(balance["amountKopecks"], 10_000)
        # Balance is credited once, not per duplicate callback.
        self.assertEqual(balance["transactions"][0]["amountKopecks"], 10_000)

    def test_webhook_amount_mismatch_does_not_credit(self):
        self.auth()
        with patch("python_port.platega.PlategaClient.create_transaction", return_value={
                "transactionId": "tx-3", "redirect": "https://pay.example/form", "status": "PENDING"}):
            self.client.post("/api/balance/topup", json={
                "provider": "platega", "amountKopecks": 10_000},
                headers={"Origin": ORIGIN, "Idempotency-Key": "topup-key-0000003"})
        with patch("python_port.platega.PlategaClient.get_transaction", return_value={
                "status": "CONFIRMED", "paymentDetails": {"amount": 999}}):
            response = self.client.post(WEBHOOK_PATH, json={"id": "tx-3", "status": "CONFIRMED"},
                                        headers={"X-MerchantId": "merchant-1", "X-Secret": "s3cret"})
        self.assertEqual(response.json()["status"], "amount_mismatch")
        balance = self.client.get("/api/balance", headers={"Origin": ORIGIN}).json()
        self.assertEqual(balance["amountKopecks"], 0)

    def test_status_polling_confirms_payment_without_webhook(self):
        self.auth()
        with patch("python_port.platega.PlategaClient.create_transaction", return_value={
                "transactionId": "tx-4", "redirect": "https://pay.example/form", "status": "PENDING"}):
            self.client.post("/api/balance/topup", json={
                "provider": "platega", "amountKopecks": 10_000},
                headers={"Origin": ORIGIN, "Idempotency-Key": "topup-key-0000004"})
        with patch("python_port.platega.PlategaClient.get_transaction", return_value={
                "status": "CONFIRMED", "paymentDetails": {"amount": 100}}):
            response = self.client.get("/api/payments/tx-4", headers={"Origin": ORIGIN})
        self.assertEqual(response.json()["status"], "confirmed")
        balance = self.client.get("/api/balance", headers={"Origin": ORIGIN}).json()
        self.assertEqual(balance["amountKopecks"], 10_000)

    def test_disabled_platega_keeps_routes_absent(self):
        settings = make_settings(self.root, platega_enabled=False, local_insecure=True, demo_enabled=True)
        client = TestClient(create_app(settings), base_url=ORIGIN)
        try:
            # The webhook path is whitelisted in the security middleware but no
            # route is registered when Platega is off, so it fails closed.
            self.assertEqual(client.post(WEBHOOK_PATH, json={"id": "x", "status": "CONFIRMED"}).status_code, 503)
            client.post("/api/auth/telegram", json={"initData": init_data(4242)}, headers={"Origin": ORIGIN})
            response = client.post("/api/balance/topup", json={
                "provider": "platega", "amountKopecks": 10_000},
                headers={"Origin": ORIGIN, "Idempotency-Key": "topup-key-0000005"})
            # Without a provider the request falls back to the demo top-up ledger.
            self.assertEqual(response.status_code, 200)
            self.assertTrue(response.json()["demo"])
        finally:
            client.close()


if __name__ == "__main__":
    unittest.main()
