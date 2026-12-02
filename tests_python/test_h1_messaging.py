import json
import tempfile
import unittest
from pathlib import Path
from contextlib import closing
from unittest.mock import patch

from fastapi.testclient import TestClient
from python_port.app import Settings, connect, create_app
from python_port.bot import process_message
from python_port.bot_delivery import enqueue_expiry_reminders, process_one
from test_h1_app import TOKEN, init_data

ORIGIN = "http://testserver"


def message(uid, text=None, message_id=1, **extra):
    return {"chat":{"id":uid,"type":"private"},"from":{"id":uid},"message_id":message_id,**({"text":text} if text else {}),**extra}


class MessagingTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(); root=Path(self.tmp.name); static=root/'static'; static.mkdir(); (static/'index.html').write_text('ok')
        self.settings=Settings(ORIGIN,root/'db',static,TOKEN,local_insecure=True,demo_enabled=True,admin_ids=frozenset({'42'}),roulette_enabled=True)
        self.app=create_app(self.settings); self.client=TestClient(self.app,base_url=ORIGIN); self.h={'origin':ORIGIN}

    def tearDown(self): self.client.close();self.tmp.cleanup()

    def msg(self, uid, text=None, message_id=1, **extra):
        return process_message(self.settings.database_path,message(uid,text,message_id,**extra),ORIGIN,self.settings.admin_ids)

    def test_admin_confirm_copy_rate_limit_and_no_auto_retry(self):
        self.msg(43,'/start'); self.msg(44,'/start'); self.msg(44,'/stopads')
        self.assertIn('недоступна',self.msg(43,'/broadcast')[1])
        self.msg(42,'/broadcast');self.msg(42,None,10,photo=[{'file_id':'fake'}])
        self.assertIn('поставлена',self.msg(42,'/broadcast_confirm')[1])
        self.assertIn('Нет подготовленного',self.msg(42,'/broadcast_confirm')[1])
        calls=[]
        def failed(token,method,payload): calls.append((method,payload));return None
        self.assertTrue(process_one(self.settings,sender=failed,now=2000000000))
        self.assertEqual(calls[0][0],'copyMessage'); self.assertEqual(calls[0][1]['message_id'],10)
        def rate_limited(token,method,payload): return {'ok':False,'error_code':429,'parameters':{'retry_after':5}}
        self.assertTrue(process_one(self.settings,sender=rate_limited,now=2000000000))
        self.assertFalse(process_one(self.settings,sender=failed,now=2000000001))
        self.assertTrue(process_one(self.settings,sender=lambda *_:{'ok':True},now=2000000005))
        with closing(connect(self.settings.database_path)) as db:
            rows=db.execute('select telegram_id,status from bot_deliveries order by telegram_id').fetchall()
        self.assertEqual({r['telegram_id'] for r in rows},{'42','43'})
        self.assertEqual(sorted(r['status'] for r in rows),['failed','sent'])
        self.assertIn('ошибок 1',self.msg(42,'/broadcast_status')[1])

    def test_preferences_skip_broadcast_after_enqueue(self):
        self.msg(42,'/broadcast');self.msg(42,'hello',55);self.msg(45,'/start');self.msg(42,'/broadcast_confirm')
        self.msg(45,'/stopads')
        calls=[]
        while process_one(self.settings,sender=lambda _,m,p:(calls.append(p) or {'ok':True}),now=2000000000): pass
        self.assertTrue(all(str(call['chat_id']) != '45' for call in calls))
        with closing(connect(self.settings.database_path)) as db:
            self.assertEqual(db.execute("select status from bot_deliveries where telegram_id='45'").fetchone()[0],'skipped')

    def test_demo_order_outcome_is_queued_once(self):
        self.client.post('/api/auth/telegram',json={'initData':init_data(43)},headers=self.h)
        headers={**self.h,'Idempotency-Key':'topupmessage12345'}
        self.client.post('/api/balance/topup',json={'amountKopecks':30000,'provider':'platega'},headers=headers)
        order=self.client.post('/api/orders',json={'planCode':'30-days'},headers={**self.h,'Idempotency-Key':'ordermessage12345'}).json()['order']
        endpoint=f"/api/orders/{order['id']}/demo-pay"
        self.client.post(endpoint,json={'scenario':'success'},headers=self.h)
        self.client.post(endpoint,json={'scenario':'success'},headers=self.h)
        sent=[]
        self.assertTrue(process_one(self.settings,sender=lambda _,m,p:(sent.append(p) or {'ok':True}),now=2000000000))
        self.assertEqual(len(sent),1)
        self.assertIn('Заказ обработан',sent[0]['text'])
        self.assertFalse(process_one(self.settings,sender=lambda *_:{'ok':True},now=2000000000))

    def test_expiry_reminders_respect_window_changes_and_renewal(self):
        self.client.post('/api/auth/telegram',json={'initData':init_data(43)},headers=self.h)
        self.client.post('/api/balance/topup',json={'amountKopecks':100000,'provider':'platega'},headers={**self.h,'Idempotency-Key':'expirytestfund000'})
        order=self.client.post('/api/orders',json={'planCode':'30-days'},headers=self.h).json()['order']
        self.client.post(f"/api/orders/{order['id']}/demo-pay",json={'scenario':'success'},headers=self.h)
        with closing(connect(self.settings.database_path)) as db:
            expiry=db.execute("select expires_at from demo_entitlements where user_id='43'").fetchone()[0]
            db.execute("delete from bot_deliveries")
            db.commit()
        self.assertEqual(enqueue_expiry_reminders(self.settings,expiry-3*86400-1),0)
        self.assertEqual(enqueue_expiry_reminders(self.settings,expiry-3*86400),1)
        self.assertEqual(enqueue_expiry_reminders(self.settings,expiry-3*86400),0)
        prefs=self.client.get('/api/profile').json()['profile']['notificationSettings']; prefs['expiryReminder']=False
        self.client.put('/api/profile',json={'notificationSettings':prefs},headers=self.h)
        sent=[]
        self.assertTrue(process_one(self.settings,sender=lambda _,m,p:(sent.append(p) or {'ok':True}),now=expiry-3*86400))
        self.assertEqual(sent,[])
        # A renewal changes the deadline; the old queued reminder must not be sent.
        prefs['expiryReminder']=True
        self.client.put('/api/profile',json={'notificationSettings':prefs},headers=self.h)
        renewal=self.client.post('/api/orders',json={'planCode':'30-days'},headers=self.h).json()['order']
        self.client.post(f"/api/orders/{renewal['id']}/demo-pay",json={'scenario':'success'},headers=self.h)
        with closing(connect(self.settings.database_path)) as db:
            new_expiry=db.execute("select expires_at from demo_entitlements where user_id='43'").fetchone()[0]
            db.execute("delete from bot_deliveries where kind='provisioning'"); db.commit()
        self.assertEqual(enqueue_expiry_reminders(self.settings,new_expiry-3*86400),1)
        self.assertTrue(process_one(self.settings,sender=lambda _,m,p:(sent.append(p) or {'ok':True}),now=new_expiry-3*86400))
        self.assertEqual(len(sent),1); self.assertIn('Подписка скоро закончится',sent[0]['text'])

    def test_expiry_reminder_skipped_when_renewed_before_send(self):
        self.client.post('/api/auth/telegram',json={'initData':init_data(43)},headers=self.h)
        self.client.post('/api/balance/topup',json={'amountKopecks':100000,'provider':'platega'},headers={**self.h,'Idempotency-Key':'renewaltestfund00'})
        order=self.client.post('/api/orders',json={'planCode':'30-days'},headers=self.h).json()['order']
        self.client.post(f"/api/orders/{order['id']}/demo-pay",json={'scenario':'success'},headers=self.h)
        with closing(connect(self.settings.database_path)) as db:
            expiry=db.execute("select expires_at from demo_entitlements where user_id='43'").fetchone()[0]
            db.execute("delete from bot_deliveries"); db.commit()
        self.assertEqual(enqueue_expiry_reminders(self.settings,expiry-2*86400),1)
        renewal=self.client.post('/api/orders',json={'planCode':'30-days'},headers=self.h).json()['order']
        self.client.post(f"/api/orders/{renewal['id']}/demo-pay",json={'scenario':'success'},headers=self.h)
        with closing(connect(self.settings.database_path)) as db:
            db.execute("delete from bot_deliveries where kind='provisioning'"); db.commit()
        sent=[]
        self.assertTrue(process_one(self.settings,sender=lambda _,m,p:(sent.append(p) or {'ok':True}),now=expiry-2*86400))
        self.assertEqual(sent,[])
        with closing(connect(self.settings.database_path)) as db:
            self.assertEqual(db.execute("select status from bot_deliveries where kind='expiry'").fetchone()[0],'skipped')

    def test_low_balance_warning_once_and_queued_preferences(self):
        self.client.post('/api/auth/telegram',json={'initData':init_data(43)},headers=self.h)
        profile=self.client.get('/api/profile').json(); self.assertTrue(profile['notificationCapabilities']['expiryReminder'])
        prefs=profile['profile']['notificationSettings']; prefs['lowBalance']=True
        self.client.put('/api/profile',json={'notificationSettings':prefs},headers=self.h)
        self.client.post('/api/balance/topup',json={'amountKopecks':10000,'provider':'platega'},headers={**self.h,'Idempotency-Key':'lowbalancefund000'})
        order=self.client.post('/api/orders',json={'planCode':'30-days'},headers=self.h).json()['order']
        for _ in range(2): self.client.post(f"/api/orders/{order['id']}/demo-pay",json={'scenario':'success'},headers=self.h)
        with closing(connect(self.settings.database_path)) as db:
            self.assertEqual(db.execute("select count(*) from bot_deliveries where kind='low_balance'").fetchone()[0],1)
        prefs['lowBalance']=False
        self.client.put('/api/profile',json={'notificationSettings':prefs},headers=self.h)
        sent=[]
        while process_one(self.settings,sender=lambda _,m,p:(sent.append(p) or {'ok':True}),now=2000000000): pass
        self.assertEqual(len(sent),1)  # provisioning only
        self.assertNotIn('Демо-баланса',sent[0]['text'])
        prefs['lowBalance']=True
        self.client.put('/api/profile',json={'notificationSettings':prefs},headers=self.h)
        self.client.post('/api/balance/topup',json={'amountKopecks':10000,'provider':'platega'},headers={**self.h,'Idempotency-Key':'lowbalancefund001'})
        another=self.client.post('/api/orders',json={'planCode':'30-days'},headers=self.h).json()['order']
        self.client.post(f"/api/orders/{another['id']}/demo-pay",json={'scenario':'success'},headers=self.h)
        sent=[]
        while process_one(self.settings,sender=lambda _,m,p:(sent.append(p) or {'ok':True}),now=2000000000): pass
        self.assertEqual(sum('Пополните баланс' in s['text'] for s in sent),1)

    def test_removed_admin_does_not_receive_queued_demo_message(self):
        from dataclasses import replace
        self.client.post('/api/auth/telegram',json={'initData':init_data(43)},headers=self.h)
        with patch('python_port.features.secrets.randbelow',return_value=0):
            self.client.post('/api/roulette',json={},headers=self.h)
        remote = replace(self.settings, public_origin='https://example.test', local_insecure=False)
        sent=[]
        self.assertTrue(process_one(remote,sender=lambda _,m,p:(sent.append(p) or {'ok':True}),now=2000000000))
        self.assertEqual(sent,[])
        with closing(connect(self.settings.database_path)) as db:
            self.assertEqual(db.execute("select status from bot_deliveries where telegram_id='43'").fetchone()[0],'skipped')

    def test_roulette_reminder_latest_and_preference(self):
        self.client.post('/api/auth/telegram',json={'initData':init_data(43)},headers=self.h)
        with patch('python_port.features.secrets.randbelow',return_value=0):
            self.assertEqual(self.client.post('/api/roulette',json={},headers=self.h).status_code,200)
        self.msg(43,'/reminders_off')
        sent=[]
        self.assertTrue(process_one(self.settings,sender=lambda _,m,p:(sent.append(p) or {'ok':True}),now=2000000000))
        self.assertEqual(sent,[])
        with closing(connect(self.settings.database_path)) as db:
            self.assertEqual(db.execute("select status from bot_deliveries where telegram_id='43'").fetchone()[0],'skipped')

if __name__ == '__main__': unittest.main()
