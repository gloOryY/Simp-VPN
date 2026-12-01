import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  allowedDevOrigins: ["localhost", "127.0.0.1", "*.e2b.app", "*.trycloudflare.com"],
  // The development indicator overlaps the first bottom navigation button on
  // narrow screens; real errors are still shown in the dev overlay.
  devIndicators: false,
  // Development previews can sit behind proxies: never reuse stale client
  // chunks or styles across hot reloads (production caching is unchanged).
  async headers() {
    return process.env.NODE_ENV === "development"
      ? [{ source: "/_next/static/:path*", headers: [{ key: "Cache-Control", value: "no-store, max-age=0" }] }]
      : [];
  },
};

export default nextConfig;
