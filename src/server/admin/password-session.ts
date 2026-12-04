// The admin password session: a signed, httpOnly cookie that says "this browser entered the admin password".
// Value: `<expiry ms>.<HMAC-SHA256 base64url>`. The key is AUTH_SECRET together with ADMIN_PASSWORD, so a
// new password or a new AUTH_SECRET ends every session. Web Crypto only (no Node imports): the proxy uses it too.
// Nothing here ever logs or returns the password.

export const ADMIN_COOKIE = "wf_admin";
export const ADMIN_SESSION_MS = 12 * 60 * 60 * 1000;
/** The actor recorded in the audit log and used as the admin "email" for password sessions. */
export const PASSWORD_ACTOR = "admin-password";

export interface AdminSecrets {
  authSecret: string | undefined;
  password: string | undefined;
}

export const secretsFromEnv = (env: Record<string, string | undefined> = process.env): AdminSecrets => ({
  authSecret: env.AUTH_SECRET?.trim() || undefined,
  password: env.ADMIN_PASSWORD || undefined,
});

const enc = new TextEncoder();
const MESSAGE = (exp: number) => enc.encode(`admin-password-session|v1|${exp}`);

async function keyFor(s: AdminSecrets): Promise<CryptoKey | null> {
  if (!s.authSecret || !s.password) return null;
  const material = enc.encode(`${s.authSecret}\u0000admin-password\u0000${s.password}`);
  return crypto.subtle.importKey("raw", material, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

const toB64url = (buf: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

function fromB64url(s: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]{43}$/.test(s)) return null;
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=");
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** A new cookie value, valid for 12 hours from `now`. Null when the password gate is not configured. */
export async function signAdminSession(s: AdminSecrets, now = Date.now()): Promise<string | null> {
  const key = await keyFor(s);
  if (!key) return null;
  const exp = now + ADMIN_SESSION_MS;
  return `${exp}.${toB64url(await crypto.subtle.sign("HMAC", key, MESSAGE(exp)))}`;
}

/** True only for an unexpired value signed with the current secrets. The signature check is constant-time. */
export async function verifyAdminSession(value: string | null | undefined, s: AdminSecrets, now = Date.now()): Promise<boolean> {
  if (!value || value.length > 100) return false;
  const m = /^(\d{13,15})\.([A-Za-z0-9_-]+)$/.exec(value);
  if (!m) return false;
  const exp = Number(m[1]);
  // Expired, or further out than a fresh session could be (a forged far-future expiry).
  if (!(exp > now) || exp > now + ADMIN_SESSION_MS + 60_000) return false;
  const sig = fromB64url(m[2]);
  const key = await keyFor(s);
  if (!sig || !key) return false;
  return crypto.subtle.verify("HMAC", key, sig, MESSAGE(exp));
}

/** One cookie's value from a Cookie header. */
export function readCookie(header: string | null | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
}

/** Whether a request carries a valid admin password session. */
export const hasPasswordSession = (headers: { get(name: string): string | null }, s: AdminSecrets = secretsFromEnv(), now = Date.now()) =>
  verifyAdminSession(readCookie(headers.get("cookie"), ADMIN_COOKIE), s, now);

export interface CookieOptions {
  httpOnly: true;
  sameSite: "lax";
  secure: boolean;
  path: "/";
  maxAge: number;
}

export const adminCookieOptions = (maxAgeSec: number, nodeEnv = process.env.NODE_ENV): CookieOptions => ({
  httpOnly: true,
  sameSite: "lax",
  secure: nodeEnv === "production",
  path: "/",
  maxAge: maxAgeSec,
});
