import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Client } from "pg";
const origin=process.env.NIGHTLINK_TEST_URL;
const dbUrl=process.env.NIGHTLINK_TEST_DATABASE_URL;
test("roulette is atomic, credits at most once, and expires discounts at payment", {skip:!origin||!dbUrl}, async()=>{
 const db=new Client({connectionString:dbUrl}); await db.connect(); let userId:string|undefined;
 try {
  const session=await fetch(`${origin}/api/demo/session`,{method:"POST",headers:{"content-type":"application/json"},body:"{}"});assert.equal(session.status,200);
  const cookie=session.headers.get("set-cookie")!.split(";")[0];
  const hash=createHash("sha256").update(cookie.split("=")[1]).digest("hex");
  userId=(await db.query('select id from users where demo_session_hash=$1',[hash])).rows[0].id;
  const call=(path:string,method="GET",body?:object,site=origin!)=>fetch(`${origin}${path}`,{method,headers:{cookie,origin:site,"content-type":"application/json"},...(body ? {body:JSON.stringify(body)} : {})});
  assert.equal((await call('/api/roulette','POST',{},'https://evil.test')).status,403);
  const spins=await Promise.all(Array.from({length:5},()=>call('/api/roulette','POST',{kind:'cash',value:100})));
  assert.deepEqual(spins.map(x=>x.status).sort(),[200,409,409,409,409]);
  const records=await db.query('select kind, value from roulette_spins where user_id=$1',[userId]);assert.equal(records.rows.length,1);
  const record=records.rows[0];
  const balance=await db.query('select amount_kopecks from balance_accounts where user_id=$1',[userId]);
  const ledger=await db.query("select amount_kopecks from balance_transactions where user_id=$1 and provider='demo' and reference like 'roulette:%'",[userId]);
  if(record.kind==='cash') {assert.equal(Number(balance.rows[0].amount_kopecks),record.value*100);assert.equal(ledger.rows.length,1);assert.equal(Number(ledger.rows[0].amount_kopecks),record.value*100);} else assert.equal(ledger.rows.length,0);
  await db.query("insert into roulette_spins (user_id,kind,value,created_at,discount_expires_at) values ($1,'discount',15,now(),now()+interval '10 hours')",[userId]);
  const catalog=await (await call('/api/plans')).json();assert.equal(catalog.discount.percent,15);assert.equal(catalog.plans.find((p:{code:string})=>p.code==='30-days').priceKopecks,25415);
  const orderResponse=await call('/api/orders','POST',{planCode:'30-days',priceKopecks:1});assert.equal(orderResponse.status,201);const order=(await orderResponse.json()).order;assert.equal(order.priceKopecks,25415);
  await db.query("insert into balance_accounts (user_id,amount_kopecks) values ($1,100000) on conflict (user_id) do update set amount_kopecks=100000",[userId]);
  const paidResponse=await call('/api/orders','POST',{planCode:'30-days'});const paidOrder=(await paidResponse.json()).order;
  const paid=await call(`/api/orders/${paidOrder.id}/demo-pay`,'POST',{scenario:'success'});assert.equal(paid.status,200);
  const afterPaid=await db.query('select amount_kopecks from balance_accounts where user_id=$1',[userId]);assert.equal(Number(afterPaid.rows[0].amount_kopecks),74585);
  await db.query("update orders set discount_expires_at=now()-interval '1 second' where id=$1",[order.id]);
  const expired=await call(`/api/orders/${order.id}/demo-pay`,'POST',{scenario:'success'});assert.equal(expired.status,409);assert.equal((await expired.json()).error.code,'discount_expired');
  await db.query("update roulette_spins set discount_expires_at=now()-interval '1 second' where user_id=$1 and kind='discount'",[userId]);
  const full=await (await call('/api/plans')).json();assert.equal(full.discount,null);assert.equal(full.plans.find((p:{code:string})=>p.code==='30-days').priceKopecks,29900);
 } finally {if(userId) await db.query('delete from users where id=$1',[userId]);await db.end();}
});
