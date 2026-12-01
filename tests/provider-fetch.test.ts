import test from "node:test";
import assert from "node:assert/strict";
import { isPublicAddress, parseProviderBody, validateProviderUrl } from "../src/lib/provider-fetch";
import { demoGateway } from "../src/lib/gateway";

const sample="vless://11111111-1111-4111-8111-111111111111@vpn.example:443?type=tcp&security=reality&pbk=publickey&sni=example.com#private-name";
test("blocks special address ranges, including mapped and transition addresses",()=>{
 for(const address of ["127.0.0.1","10.0.0.1","169.254.169.254","100.64.0.1","192.168.0.1","192.0.2.1","::1","fe80::1","fc00::1","::ffff:127.0.0.1","2002:7f00:1::","2001:db8::1"]) assert.equal(isPublicAddress(address),false,address);
 for(const address of ["8.8.8.8","1.1.1.1","2606:4700:4700::1111"]) assert.equal(isPublicAddress(address),true,address);
});
test("rejects unsafe URL forms",()=>{
 for(const url of ["http://example.com/x","https://user:pass@example.com", "https://localhost/", "https://127.1/", "https://[::ffff:127.0.0.1]/", "https://example.com:444/", "https://example.com/#token", "https://example.com\\@127.0.0.1/"]) assert.throws(()=>validateProviderUrl(url),url);
 assert.equal(validateProviderUrl("https://example.com/path?secret=x").hostname,"example.com");
});
test("parses plain or base64 links conservatively and exposes only safe metadata",()=>{
 for(const body of [sample,Buffer.from(sample).toString("base64")]){
  const result=parseProviderBody(body,{"subscription-userinfo":"upload=12; download=34; total=99; expire=123", "profile-update-interval":"3"});
  assert.equal(result.configs.length,1);assert.deepEqual(result.metadata,{types:["vless/tcp-reality"],upload:"12",download:"34",total:"99",expire:"123",updateHours:3});
 }
 const body=`#subscription-userinfo: expire=42\n#profile-update-interval: 2\n${sample}`;
 assert.equal(parseProviderBody(body,{}).metadata.expire,"42");
 assert.throws(()=>parseProviderBody("garbage",{}),/no_supported_configs/);
});
test("demo gateway fails closed outside explicitly enabled non-production mode",async()=>{
 const env=process.env as Record<string,string|undefined>; const oldEnv=env.NODE_ENV, oldAdapter=env.GATEWAY_ADAPTER;
 try{env.NODE_ENV="production";env.GATEWAY_ADAPTER="demo";await assert.rejects(demoGateway.ensureClient("a"));await assert.rejects(demoGateway.extendClient("a",new Date()));await assert.rejects(demoGateway.revokeClient("a"));}
 finally{if(oldEnv===undefined)delete env.NODE_ENV;else env.NODE_ENV=oldEnv;if(oldAdapter===undefined)delete env.GATEWAY_ADAPTER;else env.GATEWAY_ADAPTER=oldAdapter;}
});
