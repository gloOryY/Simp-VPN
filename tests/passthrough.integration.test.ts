import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, createHash } from "node:crypto";
import { Client } from "pg";
const database=process.env.NIGHTLINK_PASSTHROUGH_TEST_DATABASE_URL, origin=process.env.NIGHTLINK_TEST_URL;
const adminId=process.env.NIGHTLINK_PASSTHROUGH_ADMIN_ID, sourceId=process.env.NIGHTLINK_PASSTHROUGH_SOURCE_ID;
test("passthrough is limited to active administrator demo token and hides provider remarks",{skip:!database||!origin||!adminId||!sourceId},async()=>{
 process.env.UPSTREAM_ENCRYPTION_KEY="0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
 const {encryptUpstream}=await import("../src/lib/upstream");const db=new Client({connectionString:database});await db.connect();
 const fake="vless://11111111-1111-4111-8111-111111111111@vpn.example:443?type=tcp&security=reality&pbk=test&sni=example.com#provider-brand";
 const hash=(x:string)=>createHash("sha256").update(x).digest("hex");const adminToken=randomBytes(32).toString("base64url"), otherToken=randomBytes(32).toString("base64url");let ids:string[]=[];
 try {
  const [plan]= (await db.query("select id from plans limit 1")).rows;assert.ok(plan);
  const admin=(await db.query("insert into users(telegram_id) values($1) returning id",[adminId])).rows[0].id;
  const other=(await db.query("insert into users(telegram_id) values($1) returning id",[String(Number(adminId)+1)])).rows[0].id;ids=[admin,other];
  for(const [uid,tok] of [[admin,adminToken],[other,otherToken]]){
   await db.query("insert into entitlements(user_id,plan_id,status,starts_at,expires_at) values($1,$2,'active',now(),now()+interval '1 hour')",[uid,plan.id]);
   await db.query("insert into subscription_urls(user_id,token_hash,encrypted_token) values($1,$2,'test')",[uid,hash(tok)]);
  }
  await db.query("insert into provider_subscriptions(id,label,created_by,encrypted_url,encrypted_configs,fingerprint,last_success_at,config_count) values($1,'Test',$2,$3,$4,$5,now(),1)",[sourceId,admin,encryptUpstream('https://example.com'),encryptUpstream(JSON.stringify([fake])),hash(sourceId!)]);
  const response=await fetch(`${origin}/sub/${adminToken}`);assert.equal(response.status,200);assert.match(response.headers.get('cache-control')!,/no-store/);const body=await response.text();assert.match(body,/#profile-title: Simp-VPN Test/);assert.match(body,/Simp-VPN%20Test%201/);assert.doesNotMatch(body,/provider-brand/);assert.match(body,/11111111-1111/);
  const otherResponse=await fetch(`${origin}/sub/${otherToken}`);assert.doesNotMatch(await otherResponse.text(),/11111111-1111/);
  await db.query("update provider_subscriptions set last_error='http_error' where id=$1",[sourceId]);const failed=await fetch(`${origin}/sub/${adminToken}`);assert.doesNotMatch(await failed.text(),/11111111-1111/);
  await db.query("update entitlements set expires_at=now()-interval '1 hour' where user_id=$1",[admin]);assert.equal((await fetch(`${origin}/sub/${adminToken}`)).status,410);
 } finally {await db.query("delete from provider_subscriptions where id=$1",[sourceId]);if(ids.length)await db.query("delete from users where id=any($1::uuid[])",[ids]);await db.end();}
});
