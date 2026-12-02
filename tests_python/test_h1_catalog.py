import concurrent.futures
import tempfile
import unittest
from pathlib import Path
from contextlib import closing
from fastapi.testclient import TestClient
from python_port.app import Settings, create_app, connect
from python_port.bot import process_message
from python_port.bot_delivery import process_one
from test_h1_app import TOKEN, init_data

ORIGIN='https://app.example.test'
OWNER='1137609580'


def message(uid, text, mid):
    return {'chat':{'id':uid,'type':'private'},'from':{'id':uid},'text':text,'message_id':mid}


class CatalogTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(); root=Path(self.tmp.name); static=root/'static'; static.mkdir(); (static/'index.html').write_text('ok')
        self.settings=Settings(ORIGIN,root/'db',static,TOKEN,demo_enabled=True,admin_ids=frozenset({OWNER}))
        self.app=create_app(self.settings); self.client=TestClient(self.app,base_url=ORIGIN); self.h={'origin':ORIGIN}

    def tearDown(self): self.client.close(); self.tmp.cleanup()
    def command(self, uid, text, mid): return process_message(self.settings.database_path,message(uid,text,mid),ORIGIN,self.settings.admin_ids)[1]
    def login(self): self.assertEqual(self.client.post('/api/auth/telegram',json={'initData':init_data(int(OWNER))},headers=self.h).status_code,200)

    def test_public_catalog_and_owner_inventory(self):
        plans=self.client.get('/api/plans').json()['plans']
        self.assertEqual([(p['code'],p['priceKopecks']) for p in plans],[('30-days',9000),('60-days',18000),('90-days',27000)])
        self.assertEqual(plans[0]['devices'],'1 устройство')
        self.assertEqual(plans[0]['traffic'],'Безлимит')
        self.assertIn('Германия',plans[0]['locations'])
        self.assertIn('автоматически',plans[0]['delivery'])
        self.assertIn('недоступна',self.command(123,'/add_lifetime 1',1))
        self.assertIn('Укажите количество',self.command(int(OWNER),'/add_lifetime -1',2))
        self.assertIn('в наличии 1',self.command(int(OWNER),'/добавитьтарифнавсегда 1',3))
        self.assertIn('уже обработана',self.command(int(OWNER),'/добавитьтарифнавсегда 1',3))
        plan=self.client.get('/api/plans').json()['plans'][-1]
        self.assertEqual((plan['title'],plan['priceKopecks'],plan['available']),('Навсегда',110000,1))
        self.assertTrue(plan['manualFulfillment']); self.assertIsNone(plan['durationDays'])
        self.assertEqual(plan['devices'],'Без ограничений')
        self.assertIn('вручную',plan['delivery'])
        disabled=TestClient(create_app(Settings(ORIGIN,self.settings.database_path,self.settings.static_path,TOKEN,admin_ids=frozenset({OWNER}))),base_url=ORIGIN)
        self.assertEqual(disabled.post('/api/orders',json={'planCode':'lifetime'},headers=self.h).status_code,403)
        disabled.close()

    def test_fulfillment_recipient_and_buyer_link(self):
        self.assertEqual(Settings(ORIGIN,self.settings.database_path,self.settings.static_path,TOKEN,admin_ids=frozenset({OWNER})).fulfillment_targets,frozenset({OWNER}))
        settings=Settings(ORIGIN,self.settings.database_path,self.settings.static_path,TOKEN,demo_enabled=True,
                          admin_ids=frozenset({OWNER}),fulfillment_ids=frozenset({'5954927985'}))
        self.assertEqual(settings.fulfillment_targets,frozenset({'5954927985'}))
        client=TestClient(create_app(settings),base_url=ORIGIN)
        self.addCleanup(client.close)
        self.command(int(OWNER),'/add_lifetime 1',1)
        self.assertEqual(client.post('/api/auth/telegram',json={'initData':init_data(int(OWNER))},headers=self.h).status_code,200)
        client.post('/api/balance/topup',json={'amountKopecks':110000,'provider':'platega'},headers={**self.h,'Idempotency-Key':'fund_fulfillment_1'})
        order=client.post('/api/orders',json={'planCode':'lifetime'},headers=self.h).json()['order']
        self.assertEqual(client.post(f"/api/orders/{order['id']}/demo-pay",json={'scenario':'success'},headers=self.h).status_code,200)
        with closing(connect(self.settings.database_path)) as db:
            rows=db.execute("SELECT telegram_id FROM bot_deliveries WHERE kind='manual_lifetime'").fetchall()
            self.assertEqual([r['telegram_id'] for r in rows],['5954927985'])
            with db:
                db.execute("INSERT OR IGNORE INTO bot_chats(telegram_id,created_at,updated_at) VALUES(?,?,?)",('5954927985',1,1))
        sent=[]
        self.assertTrue(process_one(settings,sender=lambda _,m,p:(sent.append(p) or {'ok':True}),now=2000000000))
        self.assertEqual(sent[0]['chat_id'],'5954927985')
        self.assertIn('купил подписку «Навсегда»',sent[0]['text'])
        # Demo login has no username, so the buyer link is the tg:// deep link.
        self.assertIn(f'tg://user?id={OWNER}',sent[0]['text'])

    def test_demo_manual_purchase_is_atomic_and_admin_notified(self):
        self.command(int(OWNER),'/add_lifetime 1',1); self.login()
        self.client.post('/api/balance/topup',json={'amountKopecks':220000,'provider':'platega'},headers={**self.h,'Idempotency-Key':'fund_lifetime_1234'})
        order1=self.client.post('/api/orders',json={'planCode':'lifetime'},headers=self.h).json()['order']
        order2=self.client.post('/api/orders',json={'planCode':'lifetime'},headers=self.h).json()['order']
        def pay(order):
            c=TestClient(self.app,base_url=ORIGIN,cookies=dict(self.client.cookies))
            try: return c.post(f"/api/orders/{order['id']}/demo-pay",json={'scenario':'success'},headers=self.h)
            finally: c.close()
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool: results=list(pool.map(pay,[order1,order2]))
        self.assertEqual(sorted(x.status_code for x in results),[200,409])
        winner=next(r.json()['order'] for r in results if r.status_code==200)
        self.assertEqual(winner['status'],'manual_required')
        self.assertEqual(self.client.get('/api/balance').json()['amountKopecks'],110000)
        self.assertEqual(self.client.get('/api/me/subscription').json()['status'],'none')
        self.assertFalse(any(p['code']=='lifetime' for p in self.client.get('/api/plans').json()['plans']))
        self.assertTrue(pay(winner).json()['duplicate'])
        sent=[]
        self.assertTrue(process_one(self.settings,sender=lambda _,m,p:(sent.append(p) or {'ok':True}),now=2000000000))
        self.assertIn(winner['reference'],sent[0]['text'])
        self.assertIn('купил подписку «Навсегда»',sent[0]['text'])
        self.assertIn(OWNER,sent[0]['text'])
        self.assertIn(winner['reference'],self.command(int(OWNER),'/lifetime_orders',2))
        self.assertIn('недоступна',self.command(123,f"/lifetime_done {winner['reference']}",3))
        self.assertIn('отмечен',self.command(int(OWNER),f"/lifetime_done {winner['reference']}",4))
        self.assertIn('уже обработан',self.command(int(OWNER),f"/lifetime_done {winner['reference']}",5))
        with closing(connect(self.settings.database_path)) as db:
            self.assertEqual(db.execute("SELECT status FROM demo_orders WHERE id=?",(winner['id'],)).fetchone()[0],'manual_completed')

if __name__=='__main__': unittest.main()
