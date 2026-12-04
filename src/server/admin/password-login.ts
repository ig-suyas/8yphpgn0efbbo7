// POST /api/admin-session (enter the admin password) and DELETE (sign out). Server-side only.
// - The password comes from ADMIN_PASSWORD only; it is compared in constant time and never logged,
//   stored, echoed or put in an error. The attempt text is treated the same way.
// - Wrong attempts: 5 per IP per 15 minutes and 30 per hour over everyone, counted in Postgres. A locked
//   caller gets 429 before the password is even looked at, so a lockout cannot be used to test guesses.
//   Every wrong attempt also waits a short fixed delay.
// - Success sets the signed session cookie (12 hours). Login success, failure and sign-out are audited with
//   actor "admin-password" and a keyed hash of the IP address.
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { AuditWrite } from "./repo";
import { HttpError, errorResponse, json, readBytes, readJson } from "@/server/http";
import { logEvent } from "@/server/log";
import { isSameOrigin } from "@/server/origin";
import { LIMITS, checkRate, clientIp, isRateExhausted, tooManyRequests } from "@/server/rate-limit";
import {
  ADMIN_COOKIE,
  ADMIN_SESSION_MS,
  PASSWORD_ACTOR,
  adminCookieOptions,
  hasPasswordSession,
  secretsFromEnv,
  signAdminSession,
  type AdminSecrets,
} from "./password-session";

export const WRONG_ATTEMPT_DELAY_MS = 400;
const MAX_BODY_BYTES = 1024;

const LoginBody = z.object({ password: z.string().min(1).max(200) }).strict();

export interface LoginDeps {
  audit: (a: AuditWrite) => Promise<void>;
  secrets?: AdminSecrets;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/** Equal-length digests, so the comparison takes the same time whatever the attempt is. */
export function passwordMatches(attempt: string, expected: string | undefined): boolean {
  if (!expected) return false;
  const a = createHash("sha256").update(attempt, "utf8").digest();
  const b = createHash("sha256").update(expected, "utf8").digest();
  return timingSafeEqual(a, b);
}

export function ipHash(ip: string, secret = process.env.AUTH_SECRET || "admin-audit"): string {
  return `ip:${createHmac("sha256", secret).update(`admin-audit|${ip}`).digest("hex").slice(0, 24)}`;
}

const GLOBAL = { user: "all" } as const;
const lockedMessage = (retryAfterSec: number) => {
  const e = tooManyRequests(retryAfterSec);
  return new HttpError(429, "rate_limited", "Too many attempts. Please wait and try again later.", e.detail, e.headers);
};

/** Audit failures never block the sign-in itself; they are logged without any detail. */
async function audit(deps: LoginDeps, action: AuditWrite["action"], ip: string) {
  try {
    await deps.audit({ actorEmail: PASSWORD_ACTOR, action, target: ipHash(ip) });
  } catch {
    logEvent("warn", "admin_session", "audit write failed", { action });
  }
}

export async function adminLogin(req: Request, deps: LoginDeps): Promise<Response> {
  const secrets = deps.secrets ?? secretsFromEnv();
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  try {
    if (!isSameOrigin(req)) throw new HttpError(403, "cross_origin", "This request must come from the site itself.");
    const ip = clientIp(req.headers);

    for (const lock of [
      await isRateExhausted(LIMITS.adminPasswordIp, { ip }, LIMITS.adminPasswordIp.name, now()),
      await isRateExhausted(LIMITS.adminPasswordGlobal, GLOBAL, LIMITS.adminPasswordGlobal.name, now()),
    ]) {
      if (!lock.ok) throw lockedMessage(lock.retryAfterSec);
    }

    // A body that is not one small JSON password is refused (413/415/400/422) without counting as a guess.
    const body = await readJson(req, LoginBody, MAX_BODY_BYTES);
    const ok = Boolean(secrets.authSecret) && passwordMatches(body.password, secrets.password);
    if (!ok) {
      await checkRate(LIMITS.adminPasswordIp, { ip }, LIMITS.adminPasswordIp.name, now());
      await checkRate(LIMITS.adminPasswordGlobal, GLOBAL, LIMITS.adminPasswordGlobal.name, now());
      await audit(deps, "admin_login_failed", ip);
      await sleep(WRONG_ATTEMPT_DELAY_MS);
      throw new HttpError(401, "wrong_password", "That password did not work.");
    }

    const value = await signAdminSession(secrets, now());
    if (!value) throw new HttpError(401, "wrong_password", "That password did not work.");
    await audit(deps, "admin_login", ip);
    const res = json({ ok: true });
    res.headers.append("Set-Cookie", serializeCookie(ADMIN_COOKIE, value, Math.floor(ADMIN_SESSION_MS / 1000)));
    return res;
  } catch (e) {
    return errorResponse(e, "admin_session");
  }
}

export async function adminSignOut(req: Request, deps: LoginDeps): Promise<Response> {
  try {
    if (!isSameOrigin(req)) throw new HttpError(403, "cross_origin", "This request must come from the site itself.");
    await readBytes(req, MAX_BODY_BYTES, () => new HttpError(413, "payload_too_large", "The request is too large."));
    if (await hasPasswordSession(req.headers, deps.secrets ?? secretsFromEnv(), (deps.now ?? Date.now)())) {
      await audit(deps, "admin_sign_out", clientIp(req.headers));
    }
    const res = new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
    res.headers.append("Set-Cookie", serializeCookie(ADMIN_COOKIE, "", 0));
    return res;
  } catch (e) {
    return errorResponse(e, "admin_session");
  }
}

export function serializeCookie(name: string, value: string, maxAgeSec: number, nodeEnv = process.env.NODE_ENV): string {
  const o = adminCookieOptions(maxAgeSec, nodeEnv);
  return [`${name}=${value}`, `Path=${o.path}`, `Max-Age=${o.maxAge}`, "HttpOnly", "SameSite=Lax", o.secure ? "Secure" : ""].filter(Boolean).join("; ");
}
