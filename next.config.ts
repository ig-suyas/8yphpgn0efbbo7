import { existsSync } from "node:fs";
import { join } from "node:path";
import type { NextConfig } from "next";
import { X_ROBOTS_TAG } from "./src/lib/site";

// Optional interviewer model: used only if a file exists at public/avatar/ when the app is built.
// Record the license of any file placed there (HANDOFF.md, "Avatar").
const avatarModel = ["avatar.glb", "avatar.vrm"].find((f) => existsSync(join(process.cwd(), "public", "avatar", f)));

const nextConfig: NextConfig = {
  cacheComponents: true,
  env: { NEXT_PUBLIC_AVATAR_MODEL: avatarModel ? `/avatar/${avatarModel}` : "" },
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
