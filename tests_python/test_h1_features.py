import concurrent.futures
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient
from python_port.app import Settings, create_app
from python_port.bot import record_referral_claim
from test_h1_app import TOKEN, init_data

ORIGIN = "http://testserver"


class FeatureTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.static = self.root / "static"
        self.static.mkdir()
        (self.static / "index.html").write_text("ok")
        self.settings = Settings(ORIGIN, self.root / "db", self.static, TOKEN, local_insecure=True,
                                 demo_enabled=True, admin_ids=frozenset({"42"}), roulette_enabled=True)
        self.app = create_app(self.settings)
        self.client = TestClient(self.app, base_url=ORIGIN)
        self.headers = {"origin": ORIGIN}

    def tearDown(self):
        self.client.close()
        self.temp.cleanup()

    def login(self, client, uid):
        self.assertEqual(client.post("/api/auth/telegram", json={"initData": init_data(uid)}, headers=self.headers).status_code, 200)

    def test_profile_isolated_persistent_and_validated(self):
        self.login(self.client, 42)
        profile = self.client.get("/api/profile").json()["profile"]
        prefs = profile["notificationSettings"]
        self.assertTrue(prefs["promos"])
        self.assertEqual(self.client.put("/api/profile", json={"email": "me@example.test"}, headers=self.headers).status_code, 200)
        prefs["promos"] = False
        self.assertEqual(self.client.put("/api/profile", json={"notificationSettings": prefs}, headers=self.headers).status_code, 200)
        self.assertEqual(self.client.put("/api/profile", json={"notificationSettings": {**prefs, "expiryDays": True}}, headers=self.headers).status_code, 400)
        other = TestClient(self.app, base_url=ORIGIN)
        self.login(other, 43)
        self.assertIsNone(other.get("/api/profile").json()["profile"]["email"])
        restarted = TestClient(create_app(self.settings), base_url=ORIGIN)
        restarted.cookies.update(self.client.cookies)
        saved = restarted.get("/api/profile").json()["profile"]
        self.assertEqual(saved["email"], "me@example.test")
        self.assertFalse(saved["notificationSettings"]["promos"])
        other.close(); restarted.close()

    def test_demo_topup_idempotency_and_welcome(self):
        self.assertEqual(self.client.post("/api/demo/session", headers=self.headers, json={}).status_code, 200)
        self.assertFalse(self.client.get("/api/admin/access").json()["admin"])
        headers = {**self.headers, "idempotency-key": "1234567890abcdef"}
        body = {"amountKopecks": 30000, "provider": "platega"}
        self.assertFalse(self.client.post("/api/balance/topup", json=body, headers=headers).json()["duplicate"])
        self.assertTrue(self.client.post("/api/balance/topup", json=body, headers=headers).json()["duplicate"])
        self.assertEqual(self.client.post("/api/balance/topup", json={**body, "amountKopecks": 40000}, headers=headers).status_code, 409)
        self.assertEqual(self.client.post("/api/balance/promo", json={"code": "welcome100"}, headers=self.headers).status_code, 200)
        self.assertEqual(self.client.post("/api/balance/promo", json={"code": "WELCOME100"}, headers=self.headers).status_code, 409)
        self.assertEqual(self.client.get("/api/balance").json()["amountKopecks"], 40000)

    def test_admin_promo_limit_and_deadline(self):
        self.login(self.client, 42)
        data = {"code": "SALE10", "percent": 10, "hours": 1, "maxUses": 1}
        now = int(time.time())
        with patch("python_port.features.time.time", return_value=now):
            self.assertTrue(self.client.get("/api/admin/access").json()["admin"])
            self.assertEqual(self.client.post("/api/admin/discount-promos", json=data, headers=self.headers).status_code, 201)
            self.assertEqual(self.client.post("/api/admin/discount-promos", json=data, headers=self.headers).status_code, 409)
            self.assertEqual(self.client.post("/api/balance/promo", json={"code":"SALE10"}, headers=self.headers).status_code, 200)
            self.assertEqual(self.client.get("/api/plans").json()["discount"]["percent"], 10)
            self.assertEqual(self.client.post("/api/balance/promo", json={"code":"SALE10"}, headers=self.headers).status_code, 409)
            other = TestClient(self.app, base_url=ORIGIN)
            self.login(other, 43)
            self.assertEqual(other.post("/api/admin/discount-promos", json=data, headers=self.headers).status_code, 403)
            self.assertEqual(other.post("/api/balance/promo", json={"code":"SALE10"}, headers=self.headers).status_code, 409)
            other.close()
        with patch("python_port.features.time.time", return_value=now + 3600):
            self.assertIsNone(self.client.get("/api/plans").json()["discount"])

    def test_spin_atomic_and_cash(self):
        self.client.post("/api/demo/session", headers=self.headers, json={})
        cookies = dict(self.client.cookies)
        def spin(_):
            c = TestClient(self.app, base_url=ORIGIN, cookies=cookies)
            try: return c.post("/api/roulette", json={}, headers=self.headers).status_code
            finally: c.close()
        with patch("python_port.features.secrets.randbelow", return_value=87900):
            with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
                statuses = list(pool.map(spin, range(2)))
        self.assertEqual(sorted(statuses), [200,409])
        self.assertEqual(self.client.get("/api/balance").json()["amountKopecks"], 100)
        self.assertEqual(self.client.get("/api/roulette").json()["last"]["kind"], "cash")

    def test_referral_claim_partner_and_commission_once(self):
        self.login(self.client, 42)
        code = self.client.get("/api/referrals").json()["code"]
        record_referral_claim(self.settings.database_path, {"chat":{"id":43,"type":"private"}, "from":{"id":43}, "text":f"/start ref{code}"})
        other = TestClient(self.app, base_url=ORIGIN)
        self.login(other, 43)
        header = {**self.headers, "idempotency-key":"1234567890abcdef"}
        body = {"amountKopecks": 30000, "provider": "platega"}
        self.assertEqual(other.post("/api/balance/topup", json=body, headers=header).status_code, 200)
        self.assertTrue(other.post("/api/balance/topup", json=body, headers=header).json()["duplicate"])
        referrals = self.client.get("/api/referrals").json()
        self.assertEqual(len(referrals["referrals"]), 1)
        self.assertEqual(referrals["totalKopecks"], 7500)
        self.assertEqual(self.client.get("/api/balance").json()["amountKopecks"], 7500)
        self.assertEqual(other.post("/api/referrals/partner", json={"description":"Описание аудитории", "channel":"тест"}, headers=self.headers).status_code, 201)
        self.assertEqual(other.post("/api/referrals/partner", json={"description":"Описание аудитории"}, headers=self.headers).status_code, 409)
        self.assertEqual(other.get("/api/referrals").json()["partnerStatus"], "submitted")
        other.close()

    def test_remote_demo_requires_a_verified_configured_admin(self):
        origin = 'https://app.example.test'
        app = create_app(Settings(origin,self.root/'remote_db',self.static,TOKEN,demo_enabled=True,admin_ids=frozenset({'42'})))
        a = TestClient(app,base_url=origin)
        self.assertFalse(a.get('/api/config').json()['demoAuthEnabled'])
        self.assertFalse(a.get('/api/config').json()['demoPaymentsEnabled'])
        self.assertEqual(a.post('/api/demo/session',json={},headers={'origin':origin}).status_code,403)
        self.assertEqual(a.post('/api/auth/telegram',json={'initData':init_data(43)},headers={'origin':origin}).status_code,200)
        self.assertFalse(a.get('/api/config').json()['demoPaymentsEnabled'])
        self.assertEqual(a.get('/api/balance').status_code,403)
        self.assertEqual(a.post('/api/orders',json={'planCode':'30-days'},headers={'origin':origin}).status_code,403)
        admin=TestClient(app,base_url=origin)
        self.assertEqual(admin.post('/api/auth/telegram',json={'initData':init_data(42)},headers={'origin':origin}).status_code,200)
        self.assertTrue(admin.get('/api/config').json()['demoPaymentsEnabled'])
        self.assertEqual(admin.get('/api/balance').status_code,200)
        self.assertEqual(admin.post('/api/balance/promo',json={'code':'WELCOME100'},headers={'origin':origin}).status_code,200)
        topup_headers = {'origin': origin, 'idempotency-key': 'remote-admin-test-123'}
        self.assertEqual(admin.post('/api/balance/topup', json={'amountKopecks':30000, 'provider':'platega'}, headers=topup_headers).status_code,200)
        order = admin.post('/api/orders',json={'planCode':'30-days'},headers={'origin':origin}).json()['order']
        self.assertEqual(a.post(f"/api/orders/{order['id']}/demo-pay",json={'scenario':'success'},headers={'origin':origin}).status_code,403)
        self.assertEqual(admin.post(f"/api/orders/{order['id']}/demo-pay",json={'scenario':'success'},headers={'origin':origin}).status_code,200)
        url = admin.get('/api/me/subscription').json()['profileUrl']
        # Like a real subscription link, the demo URL is bearer access, not session access.
        self.assertIn('ключи подключения не хранятся', a.get(url).text)
        rotated = admin.post('/api/me/subscription/rotate-url',headers={'origin':origin}).json()['profileUrl']
        self.assertEqual(a.get(url).status_code,404)
        self.assertEqual(a.get(rotated).status_code,200)
        disabled = TestClient(create_app(Settings(origin,self.root/'remote_db',self.static,TOKEN,admin_ids=frozenset({'42'}))),base_url=origin)
        self.assertEqual(disabled.get(rotated).status_code,503)
        disabled.close(); a.close(); admin.close()

    def test_demo_cannot_be_enabled_on_public_origin(self):
        with self.assertRaises(ValueError):
            create_app(Settings("https://example.test", self.root / "other", self.static, demo_enabled=True))


if __name__ == "__main__":
    unittest.main()
