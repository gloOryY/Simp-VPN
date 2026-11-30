"use client";

import Script from "next/script";
import { useEffect } from "react";
import { failTelegramSdkIfLoading, getTelegramWebApp, setTelegramSdkStatus } from "@/lib/telegram-webapp";

/** The SDK mutates document styles: load it only after React has hydrated. */
export function TelegramSdk() {
  // An unreachable external script may never fire load or error. Keep navigation
  // usable and offer a deliberate demo fallback rather than loading forever.
  useEffect(() => {
    const timer = window.setTimeout(failTelegramSdkIfLoading, 8_000);
    return () => window.clearTimeout(timer);
  }, []);

  return (
    <Script
      src="https://telegram.org/js/telegram-web-app.js"
      strategy="afterInteractive"
      onReady={() => {
        const app = getTelegramWebApp();
        if (!app) {
          setTelegramSdkStatus("failed");
          return;
        }
        try {
          app.ready();
          app.expand();
        } catch {
          // Older SDKs may not support these methods; auth can still work.
        }
        setTelegramSdkStatus("ready");
      }}
      onError={() => setTelegramSdkStatus("failed")}
    />
  );
}
