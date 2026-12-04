// Pure admin access decisions, shared by the proxy and the server guards. No Next or database imports.
// Admin = a verified Google email listed in ADMIN_EMAILS, or a valid admin-password session cookie.
import { isAdmin } from "@/server/auth/admin";
import type { AppSessionUser } from "@/server/auth/config";
import { PASSWORD_ACTOR } from "./password-session";

export interface AdminUser {
  email: string;
  name: string | null;
  image: string | null;
  /** How this admin got in: a Google account listed in ADMIN_EMAILS, or the admin password. */
  via: "google" | "password";
}

/** The admin view of a session user, or null when the user is not an admin. */
export function adminFrom(user: Partial<AppSessionUser> | null | undefined, admins?: Set<string>): AdminUser | null {
  if (!user || !isAdmin(user, admins)) return null;
  return { email: user.email!.trim().toLowerCase(), name: user.name ?? null, image: user.image ?? null, via: "google" };
}

/** The admin of a valid admin-password session (no person behind it, so no name or picture). */
export const PASSWORD_ADMIN: AdminUser = { email: PASSWORD_ACTOR, name: "Admin", image: null, via: "password" };

/** Google admin first (it names a person), otherwise the password session, otherwise nobody. */
export function resolveAdmin(user: Partial<AppSessionUser> | null | undefined, passwordSession: boolean, admins?: Set<string>): AdminUser | null {
  return adminFrom(user, admins) ?? (passwordSession ? PASSWORD_ADMIN : null);
}

export const ADMIN_PATH = /^\/(admin|api\/admin)(\/|$)/;
export const DEV_PREVIEW_PATH = /^\/dev\/(admin|candidate)-preview\/?$/;

export type GateDecision = "next" | "password_page" | "not_found_api";

/** The password page, reached only through the proxy's rewrite of an admin page (a direct visit is a 404). */
export const PASSWORD_PAGE_PATH = "/admin-access";
export const PASSWORD_PAGE = /^\/admin-access\/?$/;
/** The way in (enter the password, sign out). Public, same-origin only, rate limited. */
export const ADMIN_SESSION_API = /^\/api\/admin-session\/?$/;

/**
 * Proxy decision for admin paths: a Google admin or a valid admin-password session passes; anyone else gets
 * the password page (pages, URL unchanged) or a 404 (APIs). Null when the path is not an admin path.
 */
export function adminGate(
  pathname: string,
  user: Partial<AppSessionUser> | null | undefined,
  passwordSession = false,
  admins?: Set<string>,
): GateDecision | null {
  if (!ADMIN_PATH.test(pathname)) return null;
  if (resolveAdmin(user, passwordSession, admins)) return "next";
  return pathname.startsWith("/api/") ? "not_found_api" : "password_page";
}

/** Every dev-only path. The previews are public only outside production (the pages also 404 in production). */
export const DEV_PATH = /^\/dev(\/|$)/;

export function isDevPreviewPublic(pathname: string, nodeEnv: string | undefined): boolean {
  return nodeEnv !== "production" && DEV_PREVIEW_PATH.test(pathname);
}

/** Proxy decision for dev-only paths: the preview is public outside production; in production every /dev path is a 404. */
export function devGate(pathname: string, nodeEnv: string | undefined): "next" | "not_found_page" | null {
  if (!DEV_PATH.test(pathname)) return null;
  if (nodeEnv === "production") return "not_found_page";
  return isDevPreviewPublic(pathname, nodeEnv) ? "next" : null;
}
