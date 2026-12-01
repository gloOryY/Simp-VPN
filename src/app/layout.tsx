import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { TelegramSdk } from "@/components/telegram-sdk";
import { Providers } from "./providers";
import "./globals.css";
import "./loading-video.css";

export const metadata: Metadata = {
  title: "Simpsons VPN — подписка Happ VPN",
  description: "Управление сроком подписки Simpsons VPN и личной ссылкой профиля.",
  icons: { icon: "/brand/app-icon.png?v=2", apple: "/brand/app-icon.png?v=2" },
  applicationName: "Simpsons VPN",
  appleWebApp: { capable: true, statusBarStyle: "black-translucent", title: "Simpsons VPN" },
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
