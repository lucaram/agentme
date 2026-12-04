import type { NextConfig } from "next";

// Cache Components / Partial Prefetching are deliberately off for the MVP:
// almost every AGENTME screen is per-user and realtime, so classic dynamic
// rendering keeps the auth/data code simple. Revisit when adding public pages.
const nextConfig: NextConfig = {
  // Isolated browser regressions can run alongside the developer's server.
  distDir: process.env.AGENTME_TEST_DIST_DIR ?? ".next",
  typescript: { tsconfigPath: process.env.AGENTME_TEST_DIST_DIR ? "tsconfig.case7.json" : "tsconfig.json" },
  // Realtime screens must not replay stale database reads after a development hot reload.
  experimental: { serverComponentsHmrCache: false, proxyClientMaxBodySize: "20mb" },
  // The service worker (device alerts): always the latest, and only scripts from this site.
  async headers() {
    return [{ source: "/sw.js", headers: [
      { key: "Content-Type", value: "application/javascript; charset=utf-8" },
      { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
      { key: "Content-Security-Policy", value: "default-src 'self'; script-src 'self'" },
    ] }];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
