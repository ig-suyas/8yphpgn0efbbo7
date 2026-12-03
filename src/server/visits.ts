// Anonymous visit logging. No IP address or user agent is stored; the referrer keeps origin + path only.
import { z } from "zod";

export const ANON_COOKIE = "anon_id";
export const MAX_VISIT_BYTES = 4 * 1024;

export const VisitBodySchema = z.strictObject({
  path: z.string().min(1).max(500),
  referrer: z.string().max(2_000).nullable().optional(),
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isAnonId(value: string | undefined): value is string {
  return !!value && UUID.test(value);
}

/** Pathname only (no query or hash), max 200 chars. Null when it is not a same-site path. */
export function cleanPath(path: string): string | null {
  if (!path.startsWith("/") || path.startsWith("//")) return null;
  const pathname = path.split(/[?#]/)[0];
  return pathname.slice(0, 200) || null;
}

/** Origin + pathname of the referrer (no query, which can carry personal data), max 300 chars. */
export function cleanReferrer(referrer: string | null | undefined): string | null {
  if (!referrer) return null;
  try {
    const u = new URL(referrer);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return `${u.origin}${u.pathname}`.slice(0, 300);
  } catch {
    return null;
  }
}
