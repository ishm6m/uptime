import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Self-hostable single image: `node .next/standalone/server.js`
  output: "standalone",
  // PGlite ships WASM + data files that must not be bundled.
  serverExternalPackages: ["@electric-sql/pglite", "pg"],
  poweredByHeader: false,
  // Never ship the local dev database or dev encryption key in a build.
  outputFileTracingExcludes: { "*": [".data/**", ".env*"] },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ],
      },
    ];
  },
};

export default nextConfig;
