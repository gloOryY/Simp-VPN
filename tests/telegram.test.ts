import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { verifyTelegramInitData } from "../src/lib/telegram";

const BOT_TOKEN = "1234567890:TEST-token_VALUE-abcdefghijklmnop";
const NOW = new Date("2026-11-30T12:00:00Z");

/** Independent reference implementation of the Telegram initData signature. */
function signParams(params: Record<string, string>, token: string): string {
  const dataCheckString = Object.keys(params)
    .sort()
    .map((key) => `${key}=${params[key]}`)
    .join("\n");
  const secretKey = createHmac("sha256", "WebAppData").update(token).digest();
  return createHmac("sha256", secretKey).update(dataCheckString).digest("hex");
}

function buildInitData(overrides: Record<string, string> = {}, token = BOT_TOKEN) {
  const user = JSON.stringify({
    id: 42_424_242,
    first_name: "Тест",
    last_name: "Пользователь",
    username: "test_user",
    language_code: "ru",
  });
  const params: Record<string, string> = {
    auth_date: String(Math.floor(NOW.getTime() / 1000) - 60),
    chat_instance: "987654321098765432",
    query_id: "AAF_test_query_id",
    user,
    ...overrides,
  };
  const withHash = { ...params, hash: signParams(params, token) };
  return new URLSearchParams(withHash).toString();
}

test("accepts a correctly signed initData payload", () => {
  const result = verifyTelegramInitData(buildInitData(), BOT_TOKEN, { now: NOW });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.user.id, 42_424_242);
  assert.equal(result.user.firstName, "Тест");
  assert.equal(result.user.username, "test_user");
});

test("rejects a tampered payload", () => {
  const original = buildInitData();
  const params = new URLSearchParams(original);
  const user = JSON.parse(params.get("user")!) as Record<string, unknown>;
  user.id = 1;
  params.set("user", JSON.stringify(user));
  params.delete("hash");
  // Re-hash the tampered payload with the correct token would still be valid;
  // here the original (stale) hash is kept to simulate tampering in transit.
  const tampered = new URLSearchParams(original);
  tampered.set("user", params.get("user")!);
  const result = verifyTelegramInitData(tampered.toString(), BOT_TOKEN, { now: NOW });
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.error, "bad_signature");
});

test("rejects initData signed with a different bot token", () => {
  const payload = buildInitData({}, "9999999999:OTHER-token_VALUE-qrstuvwxyz");
  const result = verifyTelegramInitData(payload, BOT_TOKEN, { now: NOW });
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.error, "bad_signature");
});

test("rejects stale auth_date", () => {
  const params: Record<string, string> = {
    auth_date: String(Math.floor(NOW.getTime() / 1000) - 25 * 60 * 60),
    user: JSON.stringify({ id: 1, first_name: "Old" }),
  };
  params.hash = signParams(params, BOT_TOKEN);
  const payload = new URLSearchParams(params).toString();
  const result = verifyTelegramInitData(payload, BOT_TOKEN, { now: NOW, maxAgeSeconds: 24 * 60 * 60 });
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.error, "stale_auth_date");
});

test("rejects a payload without a hash", () => {
  const payload = new URLSearchParams({
    auth_date: String(Math.floor(NOW.getTime() / 1000)),
    user: JSON.stringify({ id: 1, first_name: "NoHash" }),
  }).toString();
  const result = verifyTelegramInitData(payload, BOT_TOKEN, { now: NOW });
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.error, "missing_hash");
});

test("rejects a payload without a usable user", () => {
  const params: Record<string, string> = {
    auth_date: String(Math.floor(NOW.getTime() / 1000)),
    user: JSON.stringify({ id: "not-a-number", first_name: "X" }),
  };
  params.hash = signParams(params, BOT_TOKEN);
  const result = verifyTelegramInitData(new URLSearchParams(params).toString(), BOT_TOKEN, { now: NOW });
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.error, "missing_user");
});

test("rejects an empty or oversized payload", () => {
  assert.equal(verifyTelegramInitData("", BOT_TOKEN, { now: NOW }).ok, false);
  assert.equal(verifyTelegramInitData("x".repeat(9_000), BOT_TOKEN, { now: NOW }).ok, false);
});
