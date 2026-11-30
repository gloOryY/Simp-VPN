import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  allowedDevOrigins: ["localhost", "127.0.0.1", "*.e2b.app", "*.trycloudflare.com"],
  // The development indicator overlaps the first bottom navigation button on
  // narrow screens; real errors are still shown in the dev overlay.
  devIndicators: false,
};

export default nextConfig;
