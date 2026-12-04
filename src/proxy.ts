// Deny by default: every route needs a signed-in, consented user, except the landing page, sign-in, Auth.js routes,
// visit logging, the health check and static files. Route handlers check the session again on the server (requireUser).
// Admin paths (/admin, /api/admin) need a Google admin (ADMIN_EMAILS) or a valid admin-password session:
// anyone else sees the password page on admin pages (same URL) and a 404 from admin APIs. Admin pages, APIs
// and actions check again on the server. /dev paths answer 404 in production.
import NextAuth, { type NextAuthRequest } from "next-auth";
import { NextResponse } from "next/server";
import { ADMIN_PATH, ADMIN_SESSION_API, PASSWORD_PAGE, PASSWORD_PAGE_PATH, adminGate, devGate } from "@/server/admin/gate";
import { hasPasswordSession } from "@/server/admin/password-session";
import { authConfig, type AppSessionUser } from "@/server/auth/config";
import { problem } from "@/server/http";
import { isSameOrigin } from "@/server/origin";
import { X_ROBOTS_TAG } from "@/lib/site";

const { auth } = NextAuth(authConfig);

// The landing page is public; it shows a sign-in call to action to signed-out visitors.
const PUBLIC_PATHS = [/^\/$/, /^\/sign-in\/?$/, /^\/api\/auth(\/|$)/, /^\/api\/visit\/?$/, /^\/api\/health\/?$/];

/** A path no route matches, so the rewrite renders the app's not-found page with a 404 status. */
const NOT_FOUND_PATH = "/__not-found";
const notFoundPage = (origin: string) => NextResponse.rewrite(new URL(NOT_FOUND_PATH, origin), { status: 404 });

/** Every response the proxy produces itself (redirects, 401/404s) also carries X-Robots-Tag. */
function tagged(res: Response): Response {
  res.headers.set("X-Robots-Tag", X_ROBOTS_TAG);
  return res;
}

export const proxy = auth(async (req) => tagged(await decide(req)));

async function decide(req: NextAuthRequest): Promise<Response> {
  const { pathname } = req.nextUrl;
  // Anything that can change state must come from this site. Auth.js has its own CSRF token.
  const reads = req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS";
  if (!reads && !pathname.startsWith("/api/auth") && !isSameOrigin(req)) {
    return problem(403, "cross_origin", "This request must come from the site itself.");
  }
  if (PUBLIC_PATHS.some((re) => re.test(pathname)) || ADMIN_SESSION_API.test(pathname)) return NextResponse.next();
  // The password page is only ever shown in place of an admin page.
  if (PASSWORD_PAGE.test(pathname)) return notFoundPage(req.nextUrl.origin);
  const dev = devGate(pathname, process.env.NODE_ENV);
  if (dev === "next") return NextResponse.next();
  if (dev === "not_found_page") return notFoundPage(req.nextUrl.origin);

  const user = req.auth?.user as Partial<AppSessionUser> | undefined;

  const gate = adminGate(pathname, user, ADMIN_PATH.test(pathname) && (await hasPasswordSession(req.headers)));
  if (gate === "next") return NextResponse.next();
  if (gate === "not_found_api") return problem(404, "not_found", "Not found.");
  if (gate === "password_page") {
    const res = NextResponse.rewrite(new URL(PASSWORD_PAGE_PATH, req.nextUrl.origin));
    res.headers.set("Cache-Control", "no-store");
    return res;
  }

  const ok = Boolean(user?.id && user.emailVerified && user.consented);
  if (ok) return NextResponse.next();

  if (pathname.startsWith("/api/")) {
    return problem(401, "unauthenticated", "Please sign in to continue.");
  }
  return NextResponse.redirect(new URL("/sign-in", req.nextUrl.origin));
}

export const config = {
  // Skip Next internals and static files (incl. the public interviewer voice clips and their manifest).
  matcher: ["/((?!_next/static|_next/image|voice/|favicon\\.ico|.*\\.(?:png|jpg|jpeg|gif|svg|webp|ico|txt|xml|woff2?|mp3|wav|glb|vrm)$).*)"],
};
