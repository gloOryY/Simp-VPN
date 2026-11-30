import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";

const origin=process.env.NIGHTLINK_TEST_URL;
const token=process.env.NIGHTLINK_TEST_BOT_TOKEN;
const adminId=process.env.NIGHTLINK_TEST_ADMIN_ID;
const otherId=process.env.NIGHTLINK_TEST_NONADMIN_ID;
const enabled=Boolean(origin && token && adminId && otherId);
test("admin API rejects non-admins and masks encrypted outbound secrets",{skip:!enabled},async()=>{
 const signed=(id:string)=>{const p=new URLSearchParams({auth_date:String(Math.floor(Date.now()/1000)),user:JSON.stringify({id:Number(id),first_name:"Integration test"})});const data=[...p].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,v])=>`${k}=${v}`).join("\n");const key=createHmac("sha256","WebAppData").update(token!).digest();p.set("hash",createHmac("sha256",key).update(data).digest("hex"));return p.toString()};
 const login=async(id:string)=>{const r=await fetch(`${origin}/api/auth/telegram`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({initData:signed(id)})});assert.equal(r.status,200);return r.headers.get("set-cookie")!.split(";")[0]};
 const call=async(path:string,cookie:string,method="GET",body?:object,requestOrigin=origin!)=>fetch(`${origin}${path}`,{method,headers:{cookie,"content-type":"application/json",origin:requestOrigin},...(body?{body:JSON.stringify(body)}:{})});
 const admin=await login(adminId!),other=await login(otherId!);const collection="/api/admin/outbounds";
 for(const method of ["GET","POST"])assert.equal((await call(collection,other,method,method==="POST"?{}:undefined)).status,403);
 assert.equal((await call(collection,admin,"POST",{},"https://evil.example")).status,403);
 const secret=`testSecret${randomUUID().replaceAll("-","")}`;const host="test-private.example";const raw=`hysteria2://${secret}@${host}:443`;
 const create=await call(collection,admin,"POST",{label:"Test source",links:`${raw}\n${raw}#duplicate\nhttps://invalid.test`,region:"Test"});assert.equal(create.status,200);const created=await create.json();assert.deepEqual(created.results.map((x:{result:string})=>x.result),["added","duplicate","invalid"]);assert.ok(!JSON.stringify(created).includes(secret));assert.ok(!JSON.stringify(created).includes(host));
 const list=await (await call(collection,admin)).json();assert.ok(!JSON.stringify(list).includes(secret));assert.ok(!JSON.stringify(list).includes(host));assert.ok(!JSON.stringify(list).includes("encryptedLink"));const item=list.outbounds.find((x:{label:string})=>x.label==="Test source");assert.ok(item);assert.equal(item.enabled,false);
 const path=`${collection}/${item.id}`;for(const method of ["PATCH","DELETE"])assert.equal((await call(path,other,method,method==="PATCH"?{enabled:true}:undefined)).status,403);
 assert.equal((await call(path,admin,"PATCH",{enabled:true})).status,200);assert.equal((await call(path,admin,"PATCH",{enabled:false})).status,200);assert.equal((await call(path,admin,"DELETE")).status,200);assert.equal((await call(path,admin,"DELETE")).status,404);
});
