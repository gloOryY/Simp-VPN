/**
 * Browser-side helpers for the Telegram Mini App environment.
 * The Telegram WebApp SDK is loaded from https://telegram.org/js/telegram-web-app.js
 * in the root layout; outside Telegram every helper degrades to null/empty.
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
 * Snapshot of the Telegram environment for useSyncExternalStore.
 * `ready` is false only while the document is still parsing and the SDK has
 * not appeared yet — queries must wait for the real answer instead of racing.
 */
export type TelegramEnv = { ready: boolean; initData: string };

const SERVER_ENV: TelegramEnv = { ready: false, initData: "" };
let cachedEnv: TelegramEnv = SERVER_ENV;

export function readTelegramEnv(): TelegramEnv {
  if (typeof window === "undefined") return SERVER_ENV;
  const app = getTelegramWebApp();
  const ready = app !== null || document.readyState !== "loading";
  const initData = app?.initData ?? "";
  if (cachedEnv.ready === ready && cachedEnv.initData === initData) return cachedEnv;
  cachedEnv = { ready, initData };
  return cachedEnv;
}

export function getServerTelegramEnv(): TelegramEnv {
  return SERVER_ENV;
}

export function subscribeTelegramEnv(onChange: () => void): () => void {
  window.addEventListener("load", onChange);
  window.addEventListener("DOMContentLoaded", onChange);
  return () => {
    window.removeEventListener("load", onChange);
    window.removeEventListener("DOMContentLoaded", onChange);
  };
}
