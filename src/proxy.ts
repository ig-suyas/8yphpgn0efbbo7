// Deny by default: every route needs a signed-in, consented user, except sign-in, Auth.js routes,
// visit logging and static files. Route handlers check the session again on the server (requireUser).
import NextAuth from "next-auth";
import { NextResponse } from "next/server";
import { authConfig, type AppSessionUser } from "@/server/auth/config";
import { problem } from "@/server/http";

const { auth } = NextAuth(authConfig);

const PUBLIC_PATHS = [/^\/sign-in\/?$/, /^\/api\/auth(\/|$)/, /^\/api\/visit\/?$/];

export const proxy = auth((req) => {
  const { pathname } = req.nextUrl;
  if (PUBLIC_PATHS.some((re) => re.test(pathname))) return NextResponse.next();

  const user = req.auth?.user as Partial<AppSessionUser> | undefined;
  const ok = Boolean(user?.id && user.emailVerified && user.consented);
  if (ok) return NextResponse.next();

  if (pathname.startsWith("/api/")) {
    return problem(401, "unauthenticated", "Please sign in to continue.");
  }
  return NextResponse.redirect(new URL("/sign-in", req.nextUrl.origin));
});

export const config = {
  // Skip Next internals and static files.
  matcher: ["/((?!_next/static|_next/image|favicon\\.ico|.*\\.(?:png|jpg|jpeg|gif|svg|webp|ico|txt|xml|woff2?|mp3|wav|glb|vrm)$).*)"],
};
