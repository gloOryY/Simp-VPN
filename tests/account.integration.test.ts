import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { Client } from "pg";

const origin = process.env.NIGHTLINK_TEST_URL;
const databaseUrl = process.env.NIGHTLINK_TEST_DATABASE_URL;
test("demo balance, idempotency, referrals and purchases", { skip: !origin || !databaseUrl }, async () => {
  const db = new Client({connectionString:databaseUrl}); await db.connect();
  const post = async (path:string,cookie:string,body:object,key?:string) => {
    const r=await fetch(`${origin}${path}`,{method:"POST",headers:{"content-type":"application/json",cookie,...(key?{"idempotency-key":key}:{})},body:JSON.stringify(body)}); return {status:r.status,body:await r.json()};
  };
  const get = async (path:string,cookie:string) => (await fetch(`${origin}${path}`,{headers:{cookie}})).json();
  const session = async () => {
    const r=await fetch(`${origin}/api/demo/session`,{method:"POST",headers:{"content-type":"application/json"},body:"{}"}); assert.equal(r.status,200);
    const cookie=r.headers.get("set-cookie")!.split(";")[0]; const raw=cookie.split("=")[1];
    const hash=createHash("sha256").update(raw).digest("hex");
    const u=await db.query('select id from users where demo_session_hash=$1',[hash]); return {cookie,id:u.rows[0].id as string};
  };
  try {
    const referrer=await session(), invitee=await session();
    await db.query('update users set referred_by=$1 where id=$2',[referrer.id,invitee.id]);
    const key=randomUUID(), topup={provider:"platega",amountKopecks:40000};
    const duplicate=await Promise.all([post('/api/balance/topup',invitee.cookie,topup,key),post('/api/balance/topup',invitee.cookie,topup,key)]);
    assert.deepEqual(duplicate.map(x=>x.status),[200,200]); assert.equal(duplicate.filter(x=>x.body.duplicate).length,1);
    assert.equal((await get('/api/balance',invitee.cookie)).amountKopecks,40000);
    assert.equal((await get('/api/balance',referrer.cookie)).amountKopecks,10000);
    assert.equal((await post('/api/balance/topup',invitee.cookie,{...topup,amountKopecks:50000},key)).status,409);
    const plan=await fetch(`${origin}/api/plans`); assert.equal(plan.status,200);
    const [o1,o2]=await Promise.all([post('/api/orders',invitee.cookie,{planCode:'30-days'}),post('/api/orders',invitee.cookie,{planCode:'30-days'})]);
    assert.equal(o1.status,201);assert.equal(o2.status,201);
    const paid=await Promise.all([post(`/api/orders/${o1.body.order.id}/demo-pay`,invitee.cookie,{scenario:'success'}),post(`/api/orders/${o2.body.order.id}/demo-pay`,invitee.cookie,{scenario:'success'})]);
    assert.deepEqual(paid.map(x=>x.status).sort(),[200,409]);
    assert.equal((await get('/api/balance',invitee.cookie)).amountKopecks,10100);
    const successful=paid[0].status===200 ? o1 : o2;
    const retry=await post(`/api/orders/${successful.body.order.id}/demo-pay`,invitee.cookie,{scenario:'success'}); assert.equal(retry.status,200);assert.equal(retry.body.duplicate,true);
    assert.equal((await get('/api/balance',invitee.cookie)).amountKopecks,10100);
    assert.equal((await post('/api/balance/promo',invitee.cookie,{code:'WELCOME100'})).status,200);
    assert.equal((await post('/api/balance/promo',invitee.cookie,{code:'WELCOME100'})).status,409);
    assert.equal((await get('/api/balance',invitee.cookie)).amountKopecks,20100);
    assert.equal((await get('/api/referrals',referrer.cookie)).totalKopecks,10000);
    assert.equal((await post('/api/referrals/partner',referrer.cookie,{description:'Пишу о технологиях и VPN'})).status,201);
  } finally { await db.end(); }
});
