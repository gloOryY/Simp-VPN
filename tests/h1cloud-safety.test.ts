import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { isAdminTelegramId } from "../src/lib/admin-identity";

test("administrator access requires an exact configured Telegram ID", () => {
  assert.equal(isAdminTelegramId("123", "456, 123"), true);
  assert.equal(isAdminTelegramId("12", "123"), false);
  assert.equal(isAdminTelegramId(null, "123"), false);
  assert.equal(isAdminTelegramId("0123", "0123"), false);
});

test("legacy source import routes and passthrough implementation are absent", () => {
  for (const file of [
    "src/app/api/admin/providers/route.ts",
    "src/app/api/admin/providers/[id]/route.ts",
    "src/app/api/admin/outbounds/route.ts",
    "src/app/api/admin/outbounds/[id]/route.ts",
    "src/lib/provider-passthrough.ts",
    "src/lib/provider-store.ts",
  ]) assert.equal(existsSync(file), false, file);
});

test("production subscription and all demo gateway mutations fail closed even with old passthrough flags", async () => {
  const env: Record<string, string | undefined> = process.env;
  const keys = ["DATABASE_URL", "NODE_ENV", "GATEWAY_ADAPTER", "DEMO_AUTH_ENABLED", "PROVIDER_PASSTHROUGH_TEST", "PROVIDER_PASSTHROUGH_SOURCE_ID"] as const;
  const old = keys.map(key => env[key]);
  try {
    env.DATABASE_URL ||= "postgresql://unused:unused@127.0.0.1:5432/unused";
    env.NODE_ENV = "production";
    env.GATEWAY_ADAPTER = "demo";
    env.DEMO_AUTH_ENABLED = "true";
    env.PROVIDER_PASSTHROUGH_TEST = "true";
    env.PROVIDER_PASSTHROUGH_SOURCE_ID = "test";
    const { demoGateway } = await import("../src/lib/gateway");
    await assert.rejects(demoGateway.ensureClient("test"), /gateway_adapter_unconfigured/);
    await assert.rejects(demoGateway.extendClient("test", new Date()), /gateway_adapter_unconfigured/);
    await assert.rejects(demoGateway.revokeClient("test"), /gateway_adapter_unconfigured/);
    const { GET } = await import("../src/app/sub/[token]/route");
    const response = await GET(new Request("https://example.test/sub/test"), { params: Promise.resolve({ token: "test" }) });
    assert.equal(response.status, 503);
    assert.match(response.headers.get("cache-control") ?? "", /no-store/);
    assert.doesNotMatch(await response.text(), /vless:\/\/|hysteria2:\/\//);
    const { pool } = await import("../src/db");
    await pool.end();
  } finally {
    keys.forEach((key, index) => { if (old[index] === undefined) delete env[key]; else env[key] = old[index]; });
  }
});
