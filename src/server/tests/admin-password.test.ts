// The admin password gate: cookie signing, the login and sign-out handlers, lockout, the proxy decision
// and the server guards. The password is read from ADMIN_PASSWORD in .env.local (or made up at random when
// there is none); it is never written in this file. Fake data only.
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { adminGate, PASSWORD_ADMIN } from "@/server/admin/gate";
import { adminRoute, requireAdminPage } from "@/server/admin/guard";
import { adminLogin, adminSignOut, passwordMatches, type LoginDeps } from "@/server/admin/password-login";
import type { AuditWrite } from "@/server/admin/repo";
import {
  ADMIN_COOKIE,
  ADMIN_SESSION_MS,
  hasPasswordSession,
  readCookie,
  signAdminSession,
  verifyAdminSession,
} from "@/server/admin/password-session";
import { checkStartupEnv } from "@/server/env";
import { LIMITS, MemoryRateStore, setRateStore } from "@/server/rate-limit";

vi.mock("next/navigation", () => ({
  unstable_rethrow: () => {},
  notFound: () => {
    throw Object.assign(new Error("not found"), { digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
  },
}));

function fromEnvLocal(name: string): string | undefined {
  if (!existsSync(".env.local")) return undefined;
  const line = readFileSync(".env.local", "utf8").split(/\r?\n/).find((l) => l.startsWith(`${name}=`));
  return line?.slice(name.length + 1) || undefined;
}

const PASSWORD = fromEnvLocal("ADMIN_PASSWORD") ?? randomBytes(12).toString("hex");
const SECRET = "test-only-auth-secret-0123456789";
const secrets = { authSecret: SECRET, password: PASSWORD };
const NOW = Date.UTC(2026, 11, 4, 12, 0, 0);
const ORIGIN = "https://app.test";
const ADMINS = "admin@example.test";
const googleAdmin = { id: "u1", email: ADMINS, emailVerified: true, consented: true };

let audit: AuditWrite[];
let clock: number;
let deps: LoginDeps;
let logged: string;

beforeEach(() => {
  setRateStore(new MemoryRateStore());
  vi.stubEnv("AUTH_SECRET", SECRET);
  vi.stubEnv("ADMIN_PASSWORD", PASSWORD);
  vi.stubEnv("ADMIN_EMAILS", ADMINS);
  audit = [];
  clock = NOW;
  deps = { audit: async (a) => void audit.push(a), secrets, now: () => clock, sleep: async () => {} };
  logged = "";
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void (logged += args.map(String).join(" ") + "\n"));
  }
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const login = (password: unknown, o: { ip?: string; origin?: string; raw?: string } = {}) =>
  adminLogin(
    new Request(`${ORIGIN}/api/admin-session`, {
      method: "POST",
      headers: { host: "app.test", origin: o.origin ?? ORIGIN, "content-type": "application/json", "x-real-ip": o.ip ?? "203.0.113.7" },
      body: o.raw ?? JSON.stringify({ password }),
    }),
    deps,
  );

const cookieOf = (res: Response) => {
  const set = res.headers.get("set-cookie") ?? "";
  return set.startsWith(`${ADMIN_COOKIE}=`) ? set.slice(ADMIN_COOKIE.length + 1).split(";")[0] : undefined;
};

const adminApi = (cookie?: string) =>
  adminRoute(
    new Request(`${ORIGIN}/api/admin/overview`, { headers: { host: "app.test", ...(cookie ? { cookie: `${ADMIN_COOKIE}=${cookie}` } : {}) } }),
    "t",
    { name: "t", windowMs: 60_000, perUser: 100, perIp: 100 },
    async (admin) => ({ who: admin.email, via: admin.via }),
    async () => null,
  );

describe("admin password session cookie", () => {
  it("verifies a fresh value and refuses tampered, expired, foreign or far-future ones", async () => {
    const value = (await signAdminSession(secrets, NOW))!;
    expect(await verifyAdminSession(value, secrets, NOW)).toBe(true);
    expect(await verifyAdminSession(value, secrets, NOW + ADMIN_SESSION_MS - 1)).toBe(true);
    expect(await verifyAdminSession(value, secrets, NOW + ADMIN_SESSION_MS)).toBe(false);

    const [exp, sig] = value.split(".");
    const flipped = sig.slice(0, -1) + (sig.endsWith("A") ? "B" : "A");
    expect(await verifyAdminSession(`${exp}.${flipped}`, secrets, NOW)).toBe(false);
    expect(await verifyAdminSession(`${Number(exp) + 1000}.${sig}`, secrets, NOW)).toBe(false);
    expect(await verifyAdminSession(value, { ...secrets, authSecret: "another-secret-0123456789" }, NOW)).toBe(false);
    expect(await verifyAdminSession(value, { ...secrets, password: `${PASSWORD}x` }, NOW)).toBe(false);
    expect(await verifyAdminSession(value, { ...secrets, password: undefined }, NOW)).toBe(false);
    for (const junk of ["", "x", `${exp}.`, `.${sig}`, `${exp}.${sig}.x`, "a".repeat(500), undefined, null]) {
      expect(await verifyAdminSession(junk, secrets, NOW)).toBe(false);
    }
    // A self-made cookie with a far-future expiry is refused even before the signature check.
    expect(await verifyAdminSession(`${NOW + 10 * ADMIN_SESSION_MS}.${sig}`, secrets, NOW)).toBe(false);
  });

  it("is not issued when the gate is not configured", async () => {
    expect(await signAdminSession({ authSecret: SECRET, password: undefined })).toBeNull();
    expect(await signAdminSession({ authSecret: undefined, password: PASSWORD })).toBeNull();
  });

  it("reads one cookie from a Cookie header", () => {
    expect(readCookie(`a=1; ${ADMIN_COOKIE}=v.x; b=2`, ADMIN_COOKIE)).toBe("v.x");
    expect(readCookie("a=1", ADMIN_COOKIE)).toBeUndefined();
    expect(readCookie(null, ADMIN_COOKIE)).toBeUndefined();
  });

  it("compares passwords without short-circuiting on length", () => {
    expect(passwordMatches(PASSWORD, PASSWORD)).toBe(true);
    expect(passwordMatches(`${PASSWORD} `, PASSWORD)).toBe(false);
    expect(passwordMatches("", PASSWORD)).toBe(false);
    expect(passwordMatches(PASSWORD, undefined)).toBe(false);
  });
});

describe("POST /api/admin-session", () => {
  it("refuses a wrong password: 401, no cookie, audited as a failure", async () => {
    const res = await login(`${PASSWORD}-wrong`);
    expect(res.status).toBe(401);
    expect(cookieOf(res)).toBeUndefined();
    expect((await res.json()).code).toBe("wrong_password");
    expect(audit).toEqual([{ actorEmail: "admin-password", action: "admin_login_failed", target: expect.stringMatching(/^ip:[0-9a-f]{24}$/) }]);
  });

  it("waits a fixed delay on a wrong attempt only", async () => {
    const waits: number[] = [];
    deps.sleep = async (ms) => void waits.push(ms);
    await login("nope-nope");
    expect(waits).toEqual([400]);
    await login(PASSWORD);
    expect(waits).toEqual([400]);
  });

  it("accepts the right password: signed httpOnly SameSite=Lax cookie for 12 hours, audited", async () => {
    const res = await login(PASSWORD);
    expect(res.status).toBe(200);
    const set = res.headers.get("set-cookie")!;
    expect(set).toMatch(/HttpOnly/);
    expect(set).toMatch(/SameSite=Lax/);
    expect(set).toMatch(/Path=\//);
    expect(set).toMatch(new RegExp(`Max-Age=${ADMIN_SESSION_MS / 1000}`));
    expect(set).not.toMatch(/Secure/); // tests run outside production
    expect(await verifyAdminSession(cookieOf(res), secrets, NOW)).toBe(true);
    expect(audit.map((a) => a.action)).toEqual(["admin_login"]);
  });

  it("marks the cookie Secure in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const res = await login(PASSWORD);
    expect(res.headers.get("set-cookie")).toMatch(/; Secure/);
  });

  it("refuses a cross-site request before looking at the password", async () => {
    const res = await login(PASSWORD, { origin: "https://evil.example" });
    expect(res.status).toBe(403);
    expect(cookieOf(res)).toBeUndefined();
    expect(audit).toEqual([]);
  });

  it("refuses a malformed or oversized body without a cookie and without counting it as a guess", async () => {
    expect((await login(undefined, { raw: "not json" })).status).toBe(400);
    expect((await login(undefined, { raw: JSON.stringify({ password: PASSWORD, extra: 1 }) })).status).toBe(422);
    expect((await login("x".repeat(5000))).status).toBe(413);
    expect(audit).toEqual([]);
    for (let i = 0; i < 6; i++) await login(undefined, { raw: "{}" });
    expect((await login(PASSWORD)).status).toBe(200);
  });

  it("refuses everything when ADMIN_PASSWORD is not set", async () => {
    deps.secrets = { authSecret: SECRET, password: undefined };
    expect((await login(PASSWORD)).status).toBe(401);
  });

  it("locks an IP after 5 wrong attempts for 15 minutes, even for the right password, with Retry-After", async () => {
    for (let i = 0; i < 5; i++) expect((await login(`wrong-${i}-attempt`)).status).toBe(401);
    const locked = await login(PASSWORD);
    expect(locked.status).toBe(429);
    expect(cookieOf(locked)).toBeUndefined();
    const retry = Number(locked.headers.get("retry-after"));
    expect(retry).toBeGreaterThan(0);
    expect(retry).toBeLessThanOrEqual(15 * 60);
    expect((await locked.json()).title).toBe("Too many attempts. Please wait and try again later.");
    // Another IP is not affected; the locked one is free again in the next window.
    expect((await login(PASSWORD, { ip: "198.51.100.4" })).status).toBe(200);
    clock += LIMITS.adminPasswordIp.windowMs;
    expect((await login(PASSWORD)).status).toBe(200);
  });

  it("caps wrong attempts at 30 per hour over every IP", async () => {
    // Stay inside one hour window and spread over many IPs, under the per-IP limit.
    clock = Math.floor(NOW / 3_600_000) * 3_600_000 + 1000;
    for (let i = 0; i < 30; i++) expect((await login(`wrong-${i}-attempt`, { ip: `192.0.2.${i}` })).status).toBe(401);
    const res = await login(PASSWORD, { ip: "198.51.100.200" });
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeLessThanOrEqual(3600);
  });

  it("never puts the password or an attempt in a response, the audit log or the console", async () => {
    const attempt = `attempt-${randomBytes(6).toString("hex")}`;
    const bodies: string[] = [];
    for (const r of [await login(attempt), await login(PASSWORD), await login(undefined, { raw: `{"password":"${attempt}"` })]) {
      bodies.push(await r.text(), JSON.stringify([...r.headers]));
    }
    deps.audit = async () => {
      throw new Error(`db down ${attempt}`);
    };
    bodies.push(await (await login(attempt)).text());
    const everything = [bodies.join("\n"), JSON.stringify(audit), logged].join("\n");
    expect(everything).not.toContain(PASSWORD);
    expect(everything).not.toContain(attempt);
  });
});

describe("DELETE /api/admin-session", () => {
  const signOut = (cookie?: string, origin = ORIGIN) =>
    adminSignOut(
      new Request(`${ORIGIN}/api/admin-session`, {
        method: "DELETE",
        headers: { host: "app.test", origin, ...(cookie ? { cookie: `${ADMIN_COOKIE}=${cookie}` } : {}) },
      }),
      deps,
    );

  it("clears the cookie and audits the sign-out of a real session", async () => {
    const cookie = cookieOf(await login(PASSWORD))!;
    audit = [];
    const res = await signOut(cookie);
    expect(res.status).toBe(204);
    expect(res.headers.get("set-cookie")).toMatch(new RegExp(`^${ADMIN_COOKIE}=; .*Max-Age=0`));
    expect(audit.map((a) => [a.actorEmail, a.action])).toEqual([["admin-password", "admin_sign_out"]]);
  });

  it("writes no audit row without a session, and refuses cross-site requests", async () => {
    expect((await signOut()).status).toBe(204);
    expect(audit).toEqual([]);
    expect((await signOut(undefined, "https://evil.example")).status).toBe(403);
  });
});

describe("guards with the admin password", () => {
  it("proxy: no cookie shows the password page, a valid cookie passes, a tampered or expired one does not", async () => {
    const value = (await signAdminSession(secrets, Date.now()))!;
    const has = (cookie?: string) => hasPasswordSession(new Headers(cookie ? { cookie: `${ADMIN_COOKIE}=${cookie}` } : {}), secrets);
    expect(adminGate("/admin", null, await has())).toBe("password_page");
    expect(adminGate("/api/admin/overview", null, await has())).toBe("not_found_api");
    expect(adminGate("/admin/candidates", null, await has(value))).toBe("next");
    expect(adminGate("/admin", null, await has(value.replace(/.$/, (c) => (c === "A" ? "B" : "A"))))).toBe("password_page");
    const expired = (await signAdminSession(secrets, Date.now() - ADMIN_SESSION_MS - 1))!;
    expect(adminGate("/api/admin/overview", null, await has(expired))).toBe("not_found_api");
  });

  it("admin API: refused without a session or with a bad cookie, allowed with a valid one", async () => {
    expect((await adminApi()).status).toBe(404);
    expect((await adminApi("123.abc")).status).toBe(404);
    const value = (await signAdminSession(secrets, Date.now()))!;
    const res = await adminApi(value);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ who: "admin-password", via: "password" });
  });

  it("admin pages: Google admin path still works; password session works; nobody else", async () => {
    const page = async (user: unknown, password: boolean) => {
      try {
        return (await requireAdminPage(async () => user as never, async () => password)).via;
      } catch (e) {
        return (e as { digest?: string }).digest;
      }
    };
    expect(await page(googleAdmin, false)).toBe("google");
    expect(await page(googleAdmin, true)).toBe("google");
    expect(await page(null, true)).toBe("password");
    expect(await page(null, false)).toBe("NEXT_HTTP_ERROR_FALLBACK;404");
    expect(await page({ ...googleAdmin, email: "someone@example.test" }, false)).toBe("NEXT_HTTP_ERROR_FALLBACK;404");
    expect(PASSWORD_ADMIN.email).toBe("admin-password");
  });
});

describe("ADMIN_PASSWORD in the startup env check", () => {
  it("is optional, but too short a value is named as invalid (by name only)", () => {
    const base = {
      DATABASE_URL: "postgres://x",
      GROQ_API_KEY: "k",
      GROQ_BASE_URL: "https://api.example.test/v1",
      GROQ_MODEL_CHAT: "c",
      GROQ_MODEL_SCORE: "s",
      AUTH_SECRET: SECRET,
      AUTH_GOOGLE_ID: "id",
      AUTH_GOOGLE_SECRET: "secret",
    };
    expect(checkStartupEnv(base).invalid).toEqual([]);
    expect(checkStartupEnv({ ...base, ADMIN_PASSWORD: PASSWORD }).invalid).toEqual([]);
    expect(checkStartupEnv({ ...base, ADMIN_PASSWORD: "short" }).invalid).toEqual(["ADMIN_PASSWORD"]);
  });
});
