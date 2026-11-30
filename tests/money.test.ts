import { test } from "node:test";
import assert from "node:assert/strict";
import { isTopupProvider, isValidTopupAmount, referralCommissionKopecks, formatKopecks } from "../src/lib/money";
test("validates provider and integer minor-unit limits", () => {
  assert.equal(isTopupProvider("platega"), true); assert.equal(isTopupProvider("rolly"), true); assert.equal(isTopupProvider("heleket"), false);
  assert.equal(isValidTopupAmount(10000), true); assert.equal(isValidTopupAmount(10000000), true); assert.equal(isValidTopupAmount(10000001), false); assert.equal(isValidTopupAmount(9999), false); assert.equal(isValidTopupAmount(10000.5), false);
});
test("calculates commission in whole kopecks and formats RUB", () => {
  assert.equal(referralCommissionKopecks(10001), 2500); assert.equal(formatKopecks(29900), "299 ₽"); assert.equal(formatKopecks(-1050), "−10,50 ₽");
});
