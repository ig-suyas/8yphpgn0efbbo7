// Admin access, checked on the server for every admin page, API route and action.
// Admin = signed-in session whose email is verified and listed in ADMIN_EMAILS (case-insensitive).
// Anyone else (signed out included) gets a 404, never a 403, so nothing reveals that /admin exists.
import { io } from "next/cache";
import { notFound, unstable_rethrow } from "next/navigation";
import type { AppSessionUser } from "@/server/auth/config";
import { errorResponse, json, problem } from "@/server/http";
import { LIMITS, checkRate, clientIp, tooManyRequests, type RateRule } from "@/server/rate-limit";
import { isSameOrigin } from "@/server/origin";
import { withRequestId } from "@/server/request-context";
import { adminFrom, type AdminUser } from "./gate";

export { isSameOrigin };

export { adminFrom, adminGate, isDevPreviewPublic, ADMIN_PATH, DEV_PREVIEW_PATH, type AdminUser, type GateDecision } from "./gate";

export type SessionGetter = () => Promise<Partial<AppSessionUser> | null | undefined>;

/** Reads the Auth.js session (imported lazily so tests can inject a session instead). */
export const sessionUser: SessionGetter = async () => {
  // Auth.js makes random values while reading a session: only ever per request, never while prerendering.
  await io();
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

export const ADMIN_LIMITS = { read: LIMITS.adminRead, write: LIMITS.adminWrite, export: LIMITS.adminExport } as const;

export const notFoundProblem = () => problem(404, "not_found", "Not found.");

/**
 * Wrap an admin API handler: admin check (404 otherwise), same-origin check, rate limit by admin and IP,
 * problem-details errors without stack traces. A handler may return a Response or JSON data.
 */
export async function adminRoute(
  req: Request,
  where: string,
  limit: RateRule,
  handler: (admin: AdminUser) => Promise<Response | unknown>,
  get: SessionGetter = sessionUser,
): Promise<Response> {
  return withRequestId(req, () => runAdmin(req, where, limit, handler, get));
}

async function runAdmin(req: Request, where: string, limit: RateRule, handler: (admin: AdminUser) => Promise<Response | unknown>, get: SessionGetter): Promise<Response> {
  try {
    const admin = adminFrom(await get());
    if (!admin) return notFoundProblem();
    if (!isSameOrigin(req)) return problem(403, "cross_origin", "This request must come from the dashboard itself.");
    const rate = await checkRate(limit, { user: admin.email, ip: clientIp(req.headers) }, where);
    if (!rate.ok) return errorResponse(tooManyRequests(rate.retryAfterSec), where);
    const out = await handler(admin);
    return out instanceof Response ? out : json(out);
  } catch (e) {
    unstable_rethrow(e);
    return errorResponse(e, where);
  }
}
