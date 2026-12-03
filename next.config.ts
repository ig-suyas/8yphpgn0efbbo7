import type { NextConfig } from "next";
import { X_ROBOTS_TAG } from "./src/lib/site";

const nextConfig: NextConfig = {
  cacheComponents: true,
  // The whole site is private: tell crawlers not to index any response, pages and files alike.
  async headers() {
    return [{ source: "/:path*", headers: [{ key: "X-Robots-Tag", value: X_ROBOTS_TAG }] }];
  },
  partialPrefetching: true,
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
