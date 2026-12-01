import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { Pool } from "pg";

const origin=process.env.NIGHTLINK_TEST_URL, token=process.env.NIGHTLINK_TEST_BOT_TOKEN, adminId=process.env.NIGHTLINK_TEST_ADMIN_ID, otherId=process.env.NIGHTLINK_TEST_NONADMIN_ID, database=process.env.NIGHTLINK_PROVIDER_TEST_DATABASE_URL;
const enabled=Boolean(origin && token && adminId && otherId && database);
test("admin import: authorization, masking, encrypted storage, refresh failure and audit",{skip:!enabled},async()=>{
 const sign=(id:string)=>{const p=new URLSearchParams({auth_date:String(Math.floor(Date.now()/1000)),user:JSON.stringify({id:Number(id),first_name:"Test"})});const data=[...p].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,v])=>`${k}=${v}`).join("\n");const key=createHmac("sha256","WebAppData").update(token!).digest();p.set("hash",createHmac("sha256",key).update(data).digest("hex"));return p.toString();};
 const login=async(id:string)=>{const r=await fetch(`${origin}/api/auth/telegram`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({initData:sign(id)})});assert.equal(r.status,200);return r.headers.get("set-cookie")!.split(";")[0];};
 const call=(path:string,cookie:string,method="GET",body?:object,requestOrigin=origin!)=>fetch(`${origin}${path}`,{method,headers:{cookie,origin:requestOrigin,"content-type":"application/json"},...(body?{body:JSON.stringify(body)}:{})});
 const admin=await login(adminId!),other=await login(otherId!),path="/api/admin/providers";
 assert.equal((await call(path,other)).status,403);assert.equal((await call(path,other,"POST",{})).status,403);assert.equal((await call(path,admin,"POST",{},"https://evil.invalid")).status,403);
 for(const url of ["https://127.0.0.1/secret","https://[::1]/","https://169.254.169.254/"]) assert.equal((await call(path,admin,"POST",{label:"Test",url})).status,400);
 const secret=randomUUID();const url=`https://github.com/arena-test-nonexistent-${secret}/missing`;
 const created=await call(path,admin,"POST",{label:"Test source",url});assert.equal(created.status,201);const {id}=await created.json();
 try {
  const result=await (await call(path,admin)).text();assert.ok(!result.includes(secret));assert.ok(!result.includes("github.com"));assert.ok(!result.includes("encrypted"));const entry=JSON.parse(result).providers.find((p:{id:string})=>p.id===id);assert.ok(entry);assert.ok(entry.lastError);assert.equal(entry.configCount,0);
  assert.equal((await call(`${path}/${id}`,other,"POST")).status,403);assert.equal((await call(`${path}/${id}`,admin,"POST",undefined,"https://evil.invalid")).status,403);
  const pool=new Pool({connectionString:database});try {const record=await pool.query("select encrypted_url from provider_subscriptions where id=$1",[id]);assert.equal(record.rowCount,1);assert.ok(!record.rows[0].encrypted_url.includes(secret));const audit=await pool.query("select event_type, details::text from audit_events where reference=$1",[id]);assert.ok(audit.rows.some(row=>row.event_type==="provider_created"));assert.ok(audit.rows.some(row=>row.event_type==="provider_refresh_failed"));assert.ok(!JSON.stringify(audit.rows).includes(secret));}finally{await pool.end();}
  assert.equal((await call(`${path}/${id}`,other,"DELETE")).status,403);
 }finally{assert.equal((await call(`${path}/${id}`,admin,"DELETE")).status,200);}
});
