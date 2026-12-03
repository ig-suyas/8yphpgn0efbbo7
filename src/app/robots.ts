import type { MetadataRoute } from "next";

/** The whole site is private: no crawler may index any path. */
export default function robots(): MetadataRoute.Robots {
  return { rules: { userAgent: "*", disallow: "/" } };
}
