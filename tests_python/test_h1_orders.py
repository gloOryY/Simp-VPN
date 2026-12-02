import concurrent.futures
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient
from python_port.app import Settings, create_app
from test_h1_app import TOKEN

ORIGIN = "http://testserver"

class OrdersTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        root = Path(self.temp.name)
        static = root / "static"; static.mkdir(); (static / "index.html").write_text("ok")
        self.app = create_app(Settings(ORIGIN, root / "db", static, TOKEN, local_insecure=True, demo_enabled=True, roulette_enabled=True))
        self.client = TestClient(self.app, base_url=ORIGIN)
        self.headers = {"origin":ORIGIN}
        self.client.post("/api/demo/session", json={}, headers=self.headers)

    def tearDown(self):
        self.client.close(); self.temp.cleanup()

    def create_order(self, key="order_request_123456"):
        r = self.client.post("/api/orders", json={"planCode":"30-days"}, headers={**self.headers,"Idempotency-Key":key})
        self.assertIn(r.status_code, (200,201)); return r.json()["order"]

    def fund(self):
        return self.client.post("/api/balance/topup", json={"amountKopecks":100000,"provider":"platega"}, headers={**self.headers,"Idempotency-Key":"fund_request_123456"})

    def test_success_duplicate_renew_rotate_expire(self):
        self.fund(); order = self.create_order()
        self.assertEqual(self.create_order()["id"], order["id"])
        endpoint=f"/api/orders/{order['id']}/demo-pay"
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            def pay(_):
                c=TestClient(self.app,base_url=ORIGIN,cookies=dict(self.client.cookies))
                try:return c.post(endpoint,json={"scenario":"success"},headers=self.headers).json()
                finally:c.close()
            result=list(pool.map(pay,range(2)))
        self.assertEqual(sorted(r["duplicate"] for r in result), [False,True])
        self.assertEqual(self.client.get("/api/balance").json()["amountKopecks"],91000)
        first=self.client.get('/api/me').json()['subscription']
        self.assertEqual(first['status'],'active'); original=first['profileUrl']
        self.assertIn('ключи подключения не хранятся', self.client.get(original).text)
        renewal=self.create_order('order_request_456789')
        self.client.post(f"/api/orders/{renewal['id']}/demo-pay",json={'scenario':'success'},headers=self.headers)
        second=self.client.get('/api/me').json()['subscription']
        self.assertEqual(second['profileUrl'],original); self.assertNotEqual(second['expiresAt'], first['expiresAt'])
        new=self.client.post('/api/me/subscription/rotate-url',json={},headers=self.headers).json()['profileUrl']
        self.assertNotEqual(new,original);self.assertEqual(self.client.get(original).status_code,404)
        self.assertEqual(self.client.post('/api/demo/expire',json={},headers=self.headers).json()['subscription']['status'],'expired')
        self.assertEqual(self.client.get(new).status_code,410)

    def test_failure_retry_and_isolation(self):
        self.fund(); o=self.create_order()
        pay=self.client.post(f"/api/orders/{o['id']}/demo-pay",json={'scenario':'provisioning_failure'},headers=self.headers)
        self.assertEqual(pay.json()['order']['status'],'provisioning_failed')
        self.assertEqual(self.client.get('/api/me').json()['subscription']['status'],'support_required')
        self.assertEqual(self.client.post(f"/api/orders/{o['id']}/retry",json={},headers=self.headers).json()['status'],'succeeded')
        self.assertEqual(self.client.get('/api/me').json()['subscription']['status'],'active')
        other=TestClient(self.app,base_url=ORIGIN);other.post('/api/demo/session',json={},headers=self.headers)
        self.assertEqual(other.get(f"/api/orders/{o['id']}").status_code,404)
        self.assertEqual(other.post(f"/api/orders/{o['id']}/retry",json={},headers=self.headers).status_code,404)
        other.close()

    def test_expired_discount_and_other_scenarios(self):
        self.fund(); o=self.create_order()
        self.assertEqual(self.client.post(f"/api/orders/{o['id']}/demo-pay",json={'scenario':'amount_mismatch'},headers=self.headers).status_code,409)
        self.assertEqual(self.client.get('/api/balance').json()['amountKopecks'],100000)
        self.assertEqual(self.client.post(f"/api/orders/{o['id']}/demo-pay",json={'scenario':'cancelled'},headers=self.headers).json()['order']['status'],'cancelled')
        with patch('python_port.features.secrets.randbelow',return_value=70000):
            self.client.post('/api/roulette',json={},headers=self.headers)
        discounted=self.create_order('order_discount_12345')
        now=int(time.time())
        with patch('python_port.orders.time.time',return_value=now+36000):
            r=self.client.post(f"/api/orders/{discounted['id']}/demo-pay",json={'scenario':'success'},headers=self.headers)
            self.assertEqual(r.json()['error']['code'],'discount_expired')
        self.assertEqual(self.client.get('/api/balance').json()['amountKopecks'],100000)

if __name__ == '__main__': unittest.main()
