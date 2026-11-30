import { test } from "node:test";
import assert from "node:assert/strict";
import { failTelegramSdkIfLoading, getServerTelegramEnv, readTelegramEnv, setTelegramSdkStatus, subscribeTelegramEnv } from "../src/lib/telegram-webapp";

test("SDK readiness gates login until the script succeeds, fails or demo is explicitly chosen", () => {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  try {
    const webApp = { initData: "signed-data", ready() {}, expand() {} };
    Object.defineProperty(globalThis, "window", { configurable: true, value: { Telegram: { WebApp: webApp } } });
    assert.deepEqual(getServerTelegramEnv(), {ready:false, failed:false, initData:""});
    assert.deepEqual(readTelegramEnv(), {ready:false, failed:false, initData:""});
    let changes = 0;
    const unsubscribe = subscribeTelegramEnv(() => { changes++; });
    failTelegramSdkIfLoading();
    assert.deepEqual(readTelegramEnv(), {ready:false, failed:true, initData:""});
    setTelegramSdkStatus("ready");
    assert.deepEqual(readTelegramEnv(), {ready:true, failed:false, initData:"signed-data"});
    failTelegramSdkIfLoading();
    assert.deepEqual(readTelegramEnv(), {ready:true, failed:false, initData:"signed-data"});
    setTelegramSdkStatus("demo");
    assert.deepEqual(readTelegramEnv(), {ready:true, failed:false, initData:""});
    setTelegramSdkStatus("ready");
    assert.deepEqual(readTelegramEnv(), {ready:true, failed:false, initData:""});
    assert.equal(readTelegramEnv(), readTelegramEnv());
    assert.equal(changes, 3);
    unsubscribe();
    setTelegramSdkStatus("failed");
    assert.equal(changes, 3);
  } finally {
    if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
    else Reflect.deleteProperty(globalThis, "window");
  }
});
