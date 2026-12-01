import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
const databaseUrl=process.env.NIGHTLINK_TEST_BOT_DATABASE_URL;
test("broadcast confirmation and delivery queue respect preferences and avoid duplicates",{skip:!databaseUrl},async()=>{
 process.env.DATABASE_URL=databaseUrl;process.env.TELEGRAM_BOT_TOKEN='123456789:TESTtoken_ABCDEFGHIJ';process.env.DEMO_AUTH_ENABLED='true';process.env.GATEWAY_ADAPTER='demo';
 const db=new Client({connectionString:databaseUrl});await db.connect();
 const audience=await import('../src/lib/bot-audience');const {processNextBotDelivery}=await import('../src/lib/bot-delivery');const {pool}=await import('../src/db');
 const originalFetch=globalThis.fetch;const calls:{method:string;payload:Record<string,unknown>}[]=[];let nextResponse:{status:number;body:object}|undefined;
 globalThis.fetch=async (url,init)=>{calls.push({method:String(url).split('/').pop()!,payload:JSON.parse(String(init?.body))});const r=nextResponse;nextResponse=undefined;return new Response(JSON.stringify(r?.body??{ok:true,result:{message_id:123}}),{status:r?.status??200,headers:{'content-type':'application/json'}})};
 const rand=String(Number.parseInt(randomUUID().replaceAll('-','').slice(0,10),16));const ids=['1','2','3','4','5'].map(prefix=>prefix+rand);const [admin,a,b,c,reminder]=ids;let userId:string|undefined;
 try {
  await audience.registerPrivateChat(a);await audience.registerPrivateChat(b);await audience.registerPrivateChat(c);await audience.setBotPreference(b,'ads',false);
  await db.query("insert into users (telegram_id,notification_settings) values ($1,'{\"promos\":false}'::jsonb)",[c]);
  await audience.beginBroadcast(admin);await audience.saveBroadcastMessage(admin,101);
  const outcomes=await Promise.all([audience.confirmBroadcast(admin),audience.confirmBroadcast(admin)]);assert.equal(outcomes.filter(Boolean).length,1);assert.equal(outcomes.find(Boolean)!.queued,2);
  await processNextBotDelivery();await processNextBotDelivery();assert.equal(calls.length,1);assert.equal(calls[0].method,'copyMessage');assert.equal(calls[0].payload.chat_id,a);assert.equal(calls[0].payload.message_id,101);
  const statuses=(await db.query("select telegram_id,status from bot_deliveries where broadcast_id=$1 order by telegram_id",[outcomes.find(Boolean)!.id])).rows;assert.equal(statuses.find(x=>x.telegram_id===a).status,'sent');assert.equal(statuses.find(x=>x.telegram_id===c).status,'skipped');
  await audience.beginBroadcast(admin);await audience.saveBroadcastMessage(admin,102);const queued=await audience.confirmBroadcast(admin);assert.ok(queued);await audience.setBotPreference(a,'ads',false);
  await processNextBotDelivery();await processNextBotDelivery();assert.equal(calls.length,1);
  await audience.registerPrivateChat(reminder);userId=(await db.query('insert into users (telegram_id) values ($1) returning id',[reminder])).rows[0].id;
  const spin=(await db.query("insert into roulette_spins(user_id,kind,value,created_at) values($1,'empty',0,now()-interval '25 hours') returning id",[userId])).rows[0].id;
  await db.query("insert into bot_deliveries(key,telegram_id,kind,spin_id,available_at) values($1,$2,'roulette',$3,now()-interval '1 minute')",[`test:${spin}`,reminder,spin]);
  nextResponse={status:429,body:{ok:false,error_code:429,description:'Too Many Requests',parameters:{retry_after:42}}};await processNextBotDelivery();let row=(await db.query('select status from bot_deliveries where spin_id=$1',[spin])).rows[0];assert.equal(row.status,'pending');
  await db.query("update bot_deliveries set available_at=now()-interval '1 second' where spin_id=$1",[spin]);await processNextBotDelivery();row=(await db.query('select status from bot_deliveries where spin_id=$1',[spin])).rows[0];assert.equal(row.status,'sent');assert.equal(calls.at(-1)!.method,'sendMessage');
  const before=calls.length;await processNextBotDelivery();assert.equal(calls.length,before);
  await audience.setBotPreference(reminder,'ads',true);
  await audience.beginBroadcast(admin);await audience.saveBroadcastMessage(admin,103);const forbiddenBroadcast=await audience.confirmBroadcast(admin);assert.ok(forbiddenBroadcast);
  nextResponse={status:403,body:{ok:false,error_code:403,description:'Forbidden'}};
  await processNextBotDelivery();await processNextBotDelivery();
  assert.equal((await db.query('select status from bot_deliveries where broadcast_id=$1 and telegram_id=$2',[forbiddenBroadcast.id,reminder])).rows[0].status,'failed');
  assert.equal((await db.query('select blocked from bot_chats where telegram_id=$1',[reminder])).rows[0].blocked,true);
  await audience.registerPrivateChat(reminder);
  const stale=(await db.query("insert into roulette_spins(user_id,kind,value,created_at) values($1,'empty',0,now()-interval '25 hours') returning id",[userId])).rows[0].id;
  await db.query("insert into roulette_spins(user_id,kind,value,created_at) values($1,'empty',0,now())",[userId]);await db.query("insert into bot_deliveries(key,telegram_id,kind,spin_id) values($1,$2,'roulette',$3)",[`test:${stale}`,reminder,stale]);await processNextBotDelivery();assert.equal((await db.query('select status from bot_deliveries where spin_id=$1',[stale])).rows[0].status,'skipped');assert.equal(calls.length,before+1);
 } finally {globalThis.fetch=originalFetch;await db.query('delete from bot_broadcasts where admin_telegram_id=$1',[admin]);await db.query('delete from bot_broadcast_drafts where admin_telegram_id=$1',[admin]);await db.query('delete from users where telegram_id = any($1::text[])',[ids]);await db.query('delete from bot_chats where telegram_id = any($1::text[])',[ids]);await db.end();await pool.end();}
});
