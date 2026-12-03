// Pure admin access decisions, shared by the proxy and the server guards. No Next or database imports.
import { isAdmin } from "@/server/auth/admin";
import type { AppSessionUser } from "@/server/auth/config";

export interface AdminUser {
  email: string;
  name: string | null;
  image: string | null;
}

/** The admin view of a session user, or null when the user is not an admin. */
export function adminFrom(user: Partial<AppSessionUser> | null | undefined, admins?: Set<string>): AdminUser | null {
  if (!user || !isAdmin(user, admins)) return null;
  return { email: user.email!.trim().toLowerCase(), name: user.name ?? null, image: user.image ?? null };
}

export const ADMIN_PATH = /^\/(admin|api\/admin)(\/|$)/;
export const DEV_PREVIEW_PATH = /^\/dev\/admin-preview\/?$/;

export type GateDecision = "next" | "not_found_page" | "not_found_api";

/** Proxy decision for admin paths: admins pass, everyone else gets a 404. Null when the path is not an admin path. */
export function adminGate(pathname: string, user: Partial<AppSessionUser> | null | undefined, admins?: Set<string>): GateDecision | null {
  if (!ADMIN_PATH.test(pathname)) return null;
  if (adminFrom(user, admins)) return "next";
  return pathname.startsWith("/api/") ? "not_found_api" : "not_found_page";
}

/** The dev preview is public only outside production (the page itself also 404s in production). */
/** Every dev-only path. */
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
