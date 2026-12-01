import { test } from "node:test";
import assert from "node:assert/strict";
import { sessionCookiePolicy } from "../src/lib/session-cookie-policy";

test("partitioned cookie is restricted to development preview hosts", () => {
  assert.deepEqual(sessionCookiePolicy("3000-abc123.e2b.app", "development"), { name:"nightlink_preview_session", sameSite:"none", secure:true, partitioned:true });
  assert.equal(sessionCookiePolicy("3000-abc123.e2b.app:443", "development").partitioned,true);
  for(const host of ["localhost:3000", "127.0.0.1:3000", "foo.trycloudflare.com", "evil-e2b.app", "3000-abc.e2b.app.evil.example"]) {
    assert.deepEqual(sessionCookiePolicy(host,"development"), {name:"nightlink_session", sameSite:"lax", secure:false, partitioned:false});
  }
  assert.deepEqual(sessionCookiePolicy("3000-abc123.e2b.app", "production"), {name:"nightlink_session", sameSite:"lax", secure:true, partitioned:false});
});
