import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  allowedDevOrigins: ["192.168.1.36", "127.0.0.1", "localhost"],
  distDir: process.env.FE_TEST_DIST_DIR || ".next",
  cacheComponents: true,
  partialPrefetching: true,
  transpilePackages: ["@a04/algorithm"],
};

export default nextConfig;
