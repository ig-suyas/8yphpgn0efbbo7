import { existsSync } from "node:fs";
import { join } from "node:path";
import type { NextConfig } from "next";
import { securityHeaders } from "./src/lib/security-headers";
import { X_ROBOTS_TAG } from "./src/lib/site";

// Optional interviewer model: used only if a file exists at public/avatar/ when the app is built.
// Record the license of any file placed there (HANDOFF.md, "Avatar").
const avatarModel = ["avatar.glb", "avatar.vrm"].find((f) => existsSync(join(process.cwd(), "public", "avatar", f)));

const nextConfig: NextConfig = {
  cacheComponents: true,
  env: { NEXT_PUBLIC_AVATAR_MODEL: avatarModel ? `/avatar/${avatarModel}` : "" },
  poweredByHeader: false,
  // Security headers, and (the whole site is private) no indexing of any response, pages and files alike.
  async headers() {
    const headers = [{ key: "X-Robots-Tag", value: X_ROBOTS_TAG }, ...securityHeaders(process.env.NODE_ENV !== "production")];
    return [{ source: "/:path*", headers }];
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
