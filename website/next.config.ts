import path from "node:path";
import type { NextConfig } from "next";

// The public website: plain files in website/out, for any static host. Uptime itself is the app in the repository root.
const nextConfig: NextConfig = {
  output: "export",
  turbopack: { root: path.join(import.meta.dirname, "..") }, // shares src/ and docs/ with the app
};

export default nextConfig;
