import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import https from "node:https";
import { Client } from "pg";
const database=process.env.NIGHTLINK_PROVIDER_TEST_DATABASE_URL;
test("refresh saves encrypted last-good snapshot and preserves it on failure",{skip:!database},async()=>{
 process.env.DATABASE_URL=database;process.env.UPSTREAM_ENCRYPTION_KEY="0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
 const {refreshProvider}=await import("../src/lib/provider-store");const {encryptUpstream,decryptUpstream,upstreamFingerprint}=await import("../src/lib/upstream");const {pool}=await import("../src/db");
 const db=new Client({connectionString:database});await db.connect();const original=https.request;let success=true;let id:string|undefined,user:string|undefined;
 const fake=(...args:unknown[])=>{const cb=args[2] as (res:PassThrough & {statusCode:number;headers:Record<string,string>})=>void;const req=new EventEmitter() as EventEmitter & {end:()=>void;destroy:(err:Error)=>void};req.destroy=e=>req.emit("error",e);req.end=()=>process.nextTick(()=>{const res=new PassThrough() as PassThrough & {statusCode:number;headers:Record<string,string>};res.statusCode=success?200:503;res.headers={"subscription-userinfo":"expire=123"};res.on("close",()=>req.emit("close"));cb(res);res.end("hysteria2://fake-secret@vpn.example:443#old-brand");});return req;};
 (https as unknown as {request:unknown}).request=fake;
 try {
  user=(await db.query("insert into users(telegram_id) values($1) returning id",[String(parseInt(randomUUID().replaceAll('-','').slice(0,10),16))])).rows[0].id;
  const url=`https://8.8.8.8/${randomUUID()}`;
  id=(await db.query("insert into provider_subscriptions(label,created_by,encrypted_url,fingerprint) values('Test',$1,$2,$3) returning id",[user,encryptUpstream(url),upstreamFingerprint(url)])).rows[0].id;
  assert.equal(await refreshProvider(id),true);
  const first=(await db.query("select * from provider_subscriptions where id=$1",[id])).rows[0];assert.equal(first.config_count,1);assert.equal(first.metadata.expire,"123");assert.ok(first.last_success_at);assert.equal(first.last_error,null);assert.ok(!first.encrypted_configs.includes("fake-secret"));assert.match(decryptUpstream(first.encrypted_configs),/fake-secret/);
  success=false;assert.equal(await refreshProvider(id),true);const second=(await db.query("select * from provider_subscriptions where id=$1",[id])).rows[0];assert.equal(second.last_error,"http_error");assert.equal(second.encrypted_configs,first.encrypted_configs);assert.equal(second.config_count,1);assert.equal(second.last_success_at.getTime(),first.last_success_at.getTime());
 } finally {(https as unknown as {request:unknown}).request=original;if(id){await db.query("delete from audit_events where reference=$1",[id]);await db.query("delete from provider_subscriptions where id=$1",[id]);}if(user)await db.query("delete from users where id=$1",[user]);await db.end();await pool.end();}
});
test("passthrough requires explicit opt-in and cannot be enabled in production",async()=>{
 process.env.DATABASE_URL ??= "postgresql://unused:unused@127.0.0.1:5432/unused";
 const {isProviderPassthroughEnabled,makeTestProfile}=await import("../src/lib/provider-passthrough");
 const env=process.env as Record<string,string|undefined>;const keys=["NODE_ENV","DEMO_AUTH_ENABLED","GATEWAY_ADAPTER","PROVIDER_PASSTHROUGH_TEST"] as const;const old=keys.map(key=>env[key]);
 try {
  env.NODE_ENV="development";env.DEMO_AUTH_ENABLED="true";env.GATEWAY_ADAPTER="demo";delete env.PROVIDER_PASSTHROUGH_TEST;assert.equal(isProviderPassthroughEnabled(),false);
  env.PROVIDER_PASSTHROUGH_TEST="true";assert.equal(isProviderPassthroughEnabled(),true);env.NODE_ENV="production";assert.equal(isProviderPassthroughEnabled(),false);
  const profile=makeTestProfile(["hysteria2://fake-password@vpn.example:443#old-brand"]);assert.match(profile,/#profile-title: Simp-VPN Test/);assert.doesNotMatch(profile,/old-brand/);assert.match(profile,/fake-password/);
 } finally {keys.forEach((key,i)=>{if(old[i]===undefined)delete env[key];else env[key]=old[i];});}
});
