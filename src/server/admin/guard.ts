// Admin access, checked on the server for every admin page, API route and action.
// Admin = signed-in session whose email is verified and listed in ADMIN_EMAILS (case-insensitive).
// Anyone else (signed out included) gets a 404, never a 403, so nothing reveals that /admin exists.
import { notFound, unstable_rethrow } from "next/navigation";
import type { AppSessionUser } from "@/server/auth/config";
import { errorResponse, json, problem } from "@/server/http";
import { RateLimiter } from "@/server/rate-limit";
import { adminFrom, type AdminUser } from "./gate";

export { adminFrom, adminGate, isDevPreviewPublic, ADMIN_PATH, DEV_PREVIEW_PATH, type AdminUser, type GateDecision } from "./gate";

export type SessionGetter = () => Promise<Partial<AppSessionUser> | null | undefined>;

/** Reads the Auth.js session (imported lazily so tests can inject a session instead). */
export const sessionUser: SessionGetter = async () => {
  const { auth } = await import("@/server/auth");
  const session = await auth();
  return session?.user as Partial<AppSessionUser> | undefined;
};

/** Pages: returns the admin or renders the 404 page. */
export async function requireAdminPage(get: SessionGetter = sessionUser): Promise<AdminUser> {
  const admin = adminFrom(await get());
  if (!admin) notFound();
  return admin;
}

/** Same-origin check: blocks cross-site requests; writes must carry a matching Origin header. */
export function isSameOrigin(req: Request): boolean {
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return false;
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  const origin = req.headers.get("origin");
  const write = req.method !== "GET" && req.method !== "HEAD";
  if (!origin) return !write;
  if (!host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export const ADMIN_LIMITERS = {
  read: new RateLimiter(120, 60_000),
  write: new RateLimiter(30, 60_000),
  export: new RateLimiter(10, 60_000),
} as const;

export const notFoundProblem = () => problem(404, "not_found", "Not found.");

/**
 * Wrap an admin API handler: admin check (404 otherwise), same-origin check, per-user rate limit,
 * problem-details errors without stack traces. A handler may return a Response or JSON data.
 */
export async function adminRoute(
  req: Request,
  where: string,
  limiter: RateLimiter,
  handler: (admin: AdminUser) => Promise<Response | unknown>,
  get: SessionGetter = sessionUser,
): Promise<Response> {
  try {
    const admin = adminFrom(await get());
    if (!admin) return notFoundProblem();
    if (!isSameOrigin(req)) return problem(403, "cross_origin", "This request must come from the dashboard itself.");
    const r = limiter.hit(`${where}:${admin.email}`);
    if (!r.ok) {
      return problem(429, "rate_limited", "Too many requests. Please wait a moment.", undefined, {
        "Retry-After": String(r.retryAfterSec),
      });
    }
    const out = await handler(admin);
    return out instanceof Response ? out : json(out);
  } catch (e) {
    unstable_rethrow(e);
    return errorResponse(e, where);
  }
}
