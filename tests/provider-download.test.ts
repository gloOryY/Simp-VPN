import test from "node:test";
import assert from "node:assert/strict";
import https from "node:https";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { fetchProviderSubscription } from "../src/lib/provider-fetch";

const sample="hysteria2://fake-password@vpn.example:443#provider-name";
test("bounded downloader follows safe redirects, rejects private redirect and oversized body",async()=>{
 const original=https.request;let calls=0;let mode:"ok"|"private"|"large"="ok";
 const fake=(...args:unknown[])=>{
  const url=args[0] as URL;const options=args[1] as {lookup:(host:string,opts:object,cb:(err:unknown,ip:string,family:number)=>void)=>void};
  const cb=args[2] as (response:PassThrough & {statusCode:number;headers:Record<string,string>})=>void;
  options.lookup(url.hostname,{},(_err,ip)=>assert.equal(ip,url.hostname));
  const req=new EventEmitter() as EventEmitter & {end:()=>void;destroy:(err:Error)=>void};
  req.destroy=(error)=>req.emit("error",error);
  req.end=()=>{const step=++calls;process.nextTick(()=>{
   const res=new PassThrough() as PassThrough & {statusCode:number;headers:Record<string,string>};
   res.statusCode=step===1 && mode!=="large" ? 302 : 200;
   res.headers=step===1 && mode!=="large" ? {location:mode==="private"?"https://127.0.0.1/admin":"https://1.1.1.1/next"} : {"profile-update-interval":"2"};
   res.on("close",()=>req.emit("close"));cb(res);res.end(mode==="large"?Buffer.alloc(1024*1024+1):sample);
  });};return req;
 };
 // No real network is opened; the mock verifies the request's pinned lookup callback.
 (https as unknown as {request:unknown}).request=fake;
 try {
  const result=await fetchProviderSubscription("https://8.8.8.8/sub");assert.equal(calls,2);assert.deepEqual(result.configs,[sample]);assert.equal(result.metadata.updateHours,2);
  calls=0;mode="private";await assert.rejects(fetchProviderSubscription("https://8.8.8.8/sub"),/blocked_address/);assert.equal(calls,1);
  calls=0;mode="large";await assert.rejects(fetchProviderSubscription("https://8.8.8.8/sub"),/too_large/);
 } finally {(https as unknown as {request:unknown}).request=original;}
});
