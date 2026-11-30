import { test } from "node:test";
import assert from "node:assert/strict";
import { isAdminTelegramId } from "../src/lib/admin-identity";
import { parseUpstream, encryptUpstream, decryptUpstream, upstreamFingerprint } from "../src/lib/upstream";

test("admin identity is an exact server-side Telegram ID match",()=>{
 assert.equal(isAdminTelegramId("123","456, 123"),true);assert.equal(isAdminTelegramId("12","123"),false);assert.equal(isAdminTelegramId(null,"123"),false);assert.equal(isAdminTelegramId("123",""),false);assert.equal(isAdminTelegramId("0123","0123"),false);
});
test("conservative link parser accepts supported forms and rejects everything else",()=>{
 const valid=["vless://12345678-1234-1234-1234-123456789abc@example.com:443?security=reality&type=tcp&sni=example.com&pbk=publicKey", "vless://12345678-1234-1234-1234-123456789abc@example.com:8443?security=tls&type=ws&path=%2Fwebsocket", "hysteria2://examplepassword@example.com:443?sni=example.com", "hy2://examplepassword@example.com:443"];
 for(const s of valid)assert.equal(parseUpstream(s).ok,true,s);
 for(const s of ["https://example.com", "vless://bad@example.com:443?security=reality", "vless://12345678-1234-1234-1234-123456789abc@example.com:443?security=none&type=tcp", "vless://12345678-1234-1234-1234-123456789abc@example.com:443?security=tls&type=ws&type=tcp", "hysteria2://@example.com:443", "hysteria2://password@example.com:0"])assert.equal(parseUpstream(s).ok,false,s);
});
test("authenticated encryption, masked metadata and keyed deduplication",()=>{
 process.env.UPSTREAM_ENCRYPTION_KEY="a1".repeat(32);
 const raw="hysteria2://sensitive_password@example.com:443?sni=example.com#label";const p=parseUpstream(raw);assert.equal(p.ok,true);if(!p.ok)return;
 assert.doesNotMatch(JSON.stringify(p.metadata),/sensitive_password|example\.com/);
 const value=encryptUpstream(raw);assert.ok(!value.includes("sensitive_password"));assert.equal(decryptUpstream(value),raw);
 const modified=value.split(".");const data=Buffer.from(modified[3],"base64url");data[0]^=1;modified[3]=data.toString("base64url");assert.throws(()=>decryptUpstream(modified.join(".")));
 const p2=parseUpstream(raw.replace("#label","#other"));assert.equal(p2.ok,true);if(p2.ok)assert.equal(upstreamFingerprint(p.canonical),upstreamFingerprint(p2.canonical));
});
