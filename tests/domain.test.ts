import assert from "node:assert/strict";
import test from "node:test";
import { addExactDays, canTransitionOrder, isEntitlementExpired, renewalWindow, shouldRevokeEntitlement, transitionOrder } from "../src/lib/domain";

test("plan periods are exact 24-hour durations, not calendar months", () => {
  const start = new Date("2026-03-28T12:00:00.000Z");
  assert.equal(addExactDays(start, 30).toISOString(), "2026-04-27T12:00:00.000Z");
});

test("renewal begins at the later of now and current expiry", () => {
  const now = new Date("2026-05-01T00:00:00.000Z");
  const future = new Date("2026-05-09T00:00:00.000Z");
  const extended = renewalWindow(future, now, 60);
  assert.equal(extended.startsAt.toISOString(), future.toISOString());
  assert.equal(extended.expiresAt.toISOString(), "2026-07-08T00:00:00.000Z");

  const expired = renewalWindow(new Date("2026-04-01T00:00:00.000Z"), now, 30);
  assert.equal(expired.startsAt.toISOString(), now.toISOString());
  assert.equal(expired.expiresAt.toISOString(), "2026-05-31T00:00:00.000Z");
});

test("expiry is inclusive and order transitions are explicit", () => {
  const expiry = new Date("2026-06-01T00:00:00.000Z");
  assert.equal(isEntitlementExpired(expiry, new Date("2026-05-31T23:59:59.999Z")), false);
  assert.equal(isEntitlementExpired(expiry, expiry), true);
  assert.equal(canTransitionOrder("pending", "paid"), true);
  assert.equal(canTransitionOrder("cancelled", "paid"), false);
  assert.equal(transitionOrder("provisioning_failed", "provisioning"), "provisioning");
  assert.throws(() => transitionOrder("provisioned", "pending"));
});

test("demo gateway requires an explicit non-production opt-in", async () => {
  const { isDemoGatewayEnabled, demoGateway } = await import("../src/lib/gateway");
  const env: Record<string, string | undefined> = process.env;
  const oldAdapter = process.env.GATEWAY_ADAPTER;
  const oldNode = process.env.NODE_ENV;
  try {
    env.NODE_ENV = "development";
    delete process.env.GATEWAY_ADAPTER;
    assert.equal(isDemoGatewayEnabled(), false);
    await assert.rejects(demoGateway.ensureClient("test"));
    process.env.GATEWAY_ADAPTER = "demo";
    assert.equal(isDemoGatewayEnabled(), true);
    env.NODE_ENV = "production";
    assert.equal(isDemoGatewayEnabled(), false);
    await assert.rejects(demoGateway.ensureClient("test"));
  } finally {
    if (oldAdapter === undefined) delete process.env.GATEWAY_ADAPTER; else process.env.GATEWAY_ADAPTER = oldAdapter;
    if (oldNode === undefined) delete env.NODE_ENV; else env.NODE_ENV = oldNode;
  }
});
