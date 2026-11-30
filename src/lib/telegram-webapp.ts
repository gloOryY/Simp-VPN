/**
 * Browser-side helpers for the Telegram Mini App environment.
 * The Telegram WebApp SDK is loaded from https://telegram.org/js/telegram-web-app.js
 * after hydration; outside Telegram every helper degrades to null/empty.
 */

export type TelegramWebApp = {
  initData: string;
  initDataUnsafe: Record<string, unknown>;
  ready: () => void;
  expand: () => void;
  close: () => void;
  openLink: (url: string) => void;
  version: string;
  platform: string;
  colorScheme: "light" | "dark";
};

declare global {
  interface Window {
    Telegram?: { WebApp?: TelegramWebApp };
  }
}

export function getTelegramWebApp(): TelegramWebApp | null {
  if (typeof window === "undefined") return null;
  const webApp = window.Telegram?.WebApp;
  if (!webApp || typeof webApp.initData !== "string") return null;
  return webApp;
}

/** Raw initData string; empty outside Telegram. */
export function getTelegramInitData(): string {
  return getTelegramWebApp()?.initData ?? "";
}

export function isTelegramMiniApp(): boolean {
  return getTelegramInitData().length > 0;
}

/**
 * Authentication must wait for the asynchronously loaded SDK. In particular,
 * a slow Telegram script must never start an unrelated local demo session.
 */
export type TelegramEnv = { ready: boolean; failed: boolean; initData: string };
type SdkStatus = "loading" | "ready" | "failed" | "demo";

const SERVER_ENV: TelegramEnv = { ready: false, failed: false, initData: "" };
let cachedEnv: TelegramEnv = SERVER_ENV;
let sdkStatus: SdkStatus = "loading";
const listeners = new Set<() => void>();

export function setTelegramSdkStatus(status: Exclude<SdkStatus, "loading">): void {
  // A user who explicitly chose a separate demo session must not be silently
  // switched to Telegram if a previously timed-out script finishes late.
  if (sdkStatus === "demo" || sdkStatus === status) return;
  sdkStatus = status;
  for (const listener of listeners) listener();
}

export function failTelegramSdkIfLoading(): void {
  if (sdkStatus === "loading") setTelegramSdkStatus("failed");
}

export function readTelegramEnv(): TelegramEnv {
  if (typeof window === "undefined") return SERVER_ENV;
  const ready = sdkStatus === "ready" || sdkStatus === "demo";
  const failed = sdkStatus === "failed";
  const initData = sdkStatus === "ready" ? getTelegramWebApp()?.initData ?? "" : "";
  if (cachedEnv.ready === ready && cachedEnv.failed === failed && cachedEnv.initData === initData) return cachedEnv;
  cachedEnv = { ready, failed, initData };
  return cachedEnv;
}

export function getServerTelegramEnv(): TelegramEnv {
  return SERVER_ENV;
}

export function subscribeTelegramEnv(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => { listeners.delete(onChange); };
}
