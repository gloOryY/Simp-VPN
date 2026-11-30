import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { TelegramSdk } from "@/components/telegram-sdk";
import { Providers } from "./providers";
import "./globals.css";

export const metadata: Metadata = {
  title: "NightLink — подписка Happ VPN",
  description: "Управление сроком подписки NightLink и личной ссылкой профиля.",
  applicationName: "NightLink",
  appleWebApp: { capable: true, statusBarStyle: "black-translucent", title: "NightLink" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#0D1320",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="ru">
      <body>
        <TelegramSdk />
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
