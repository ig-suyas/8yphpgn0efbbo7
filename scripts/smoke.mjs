// Browser smoke on the production build. No screenshots, recordings or files: only DOM, console,
// header and cookie checks, printed as PASS/FAIL lines. Starts `next start` itself with a throwaway
// AUTH_SECRET, uses fake users (removed afterwards) and a fake microphone, never calls the LLM or
// speech-to-text (a typed-track interview starts without a model call; audio uploads are answered
// inside the browser).
//
// Usage: npm run build && npm run qa:smoke            (all sections)
//        node scripts/smoke.mjs --only=security|admin|pages|soundcheck
// Env: PW_EXECUTABLE (browser binary), SMOKE_PORT (default 3931), WIDTHS (default 1440,768,390).
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createHmac, randomUUID } from "node:crypto";
import { chromium } from "playwright";
import { domChecks } from "./qa-checks.mjs";
import { SESSION_COOKIE, createTestSessions } from "./test-session.mjs";

if (existsSync(".env.local")) process.loadEnvFile(".env.local");
if (!existsSync(".next/BUILD_ID")) {
  console.log("FAIL smoke: no production build (run npm run build first)");
  process.exit(1);
}

const only = process.argv.find((a) => a.startsWith("--only="))?.slice(7);
const PORT = Number(process.env.SMOKE_PORT ?? 3931);
const BASE = `http://localhost:${PORT}`;
const WIDTHS = (process.env.WIDTHS ?? "1440,768,390").split(",").map(Number);
const HEIGHTS = { 1440: 900, 768: 1024, 390: 844 };

let failures = 0;
const report = (ok, name, detail = "") => {
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
};

const sessions = createTestSessions(process.env.DATABASE_URL);
let server;
let browser;
const visitIds = [];

async function startServer() {
  // AUTH_URL is blank on purpose, as when copied from .env.example: it must count as unset.
  const env = { ...process.env, NODE_ENV: "production", AUTH_SECRET: sessions.secret, AUTH_TRUST_HOST: "true", AUTH_URL: "", ADMIN_EMAILS: sessions.emails.admin };
  server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(PORT)], { env, stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  server.stdout.on("data", (d) => (log += d));
  server.stderr.on("data", (d) => (log += d));
  for (let i = 0; i < 100; i++) {
    if (server.exitCode !== null) break;
    const up = await fetch(`${BASE}/sign-in`).then((r) => r.ok, () => false);
    if (up) return () => log;
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`server did not start: ${log.split("\n").slice(-5).join(" ")}`);
}

/** Cookie names and attributes only, never values. */
const cookieFlags = (res) =>
  res.headers.getSetCookie().map((c) => {
    const [pair, ...attrs] = c.split(";").map((s) => s.trim());
    return { name: pair.split("=")[0], attrs: attrs.map((a) => a.toLowerCase()).filter((a) => !a.startsWith("expires") && !a.startsWith("max-age")) };
  });
const secureCookie = (c) => c.attrs.includes("httponly") && c.attrs.includes("secure") && c.attrs.includes("samesite=lax");

async function securityChecks(candidate) {
  const cookie = `${SESSION_COOKIE}=${await sessions.token(candidate)}`;
  for (const [label, path] of [["page", "/sign-in"], ["proxy 401", "/api/interviews/current"], ["voice clips", "/voice/manifest.json"]]) {
    const res = await fetch(`${BASE}${path}`, { redirect: "manual" });
    const csp = res.headers.get("content-security-policy") ?? "";
    const ok =
      csp.includes("worker-src 'self' blob:") && csp.includes("frame-ancestors 'none'") &&
      (res.headers.get("permissions-policy") ?? "").includes("microphone=(self), camera=(self)") &&
      res.headers.get("x-content-type-options") === "nosniff" && Boolean(res.headers.get("strict-transport-security"));
    report(ok, `security headers on ${label}`, `${res.status} ${path}`);
  }

  const foreign = await fetch(`${BASE}/api/interviews`, { method: "POST", headers: { cookie, origin: "https://evil.example", "content-type": "application/json" }, body: "{}" });
  const body = await foreign.json().catch(() => ({}));
  report(foreign.status === 403 && body.code === "cross_origin" && body.requestId === foreign.headers.get("x-request-id"), "cross-site POST refused with a request id", `${foreign.status} ${body.code}`);

  const https = { "x-forwarded-proto": "https", "x-forwarded-host": `localhost:${PORT}` };
  const csrf = cookieFlags(await fetch(`${BASE}/api/auth/csrf`, { headers: https }));
  report(csrf.length > 0 && csrf.every(secureCookie), "Auth.js cookies are Secure, HttpOnly, SameSite=Lax over https", csrf.map((c) => c.name).join(", "));
  const name = `__Secure-${SESSION_COOKIE}`;
  const session = cookieFlags(await fetch(`${BASE}/api/auth/session`, { headers: { ...https, cookie: `${name}=${await sessions.token(candidate, name)}` } }));
  const token = session.find((c) => c.name.startsWith(name));
  report(Boolean(token && secureCookie(token)), "session cookie is Secure, HttpOnly, SameSite=Lax", token ? token.attrs.join("; ") : "not set");

  const health = await fetch(`${BASE}/api/health`);
  report(health.status === 200 && (await health.text()) === '{"status":"ok","database":"ok"}', "health check answers signed out", `${health.status}`);

  const anon = randomUUID();
  visitIds.push(anon);
  const visit = await fetch(`${BASE}/api/visit`, { method: "POST", headers: { origin: BASE, "content-type": "application/json", cookie: `anon_id=not-a-uuid` }, body: JSON.stringify({ path: "/smoke" }) });
  const anonCookie = cookieFlags(visit).find((c) => c.name === "anon_id");
  const set = visit.headers.getSetCookie().find((c) => c.startsWith("anon_id="));
  if (set) visitIds.push(set.slice(8).split(";")[0]);
  report(visit.status === 204 && Boolean(anonCookie && secureCookie(anonCookie)), "visit cookie is Secure, HttpOnly, SameSite=Lax", anonCookie?.attrs.join("; ") ?? String(visit.status));
}

async function newContext(width, user, extra = {}) {
  const context = await browser.newContext({ viewport: { width, height: HEIGHTS[width] ?? 900 }, reducedMotion: "reduce", ...extra });
  if (user) await context.addCookies([{ name: SESSION_COOKIE, value: await sessions.token(user), url: BASE, httpOnly: true, sameSite: "Lax" }]);
  // Visit pings would add rows to the real database.
  await context.route("**/api/visit", (route) => route.fulfill({ status: 204 }));
  await context.addInitScript(() => {
    window.__csp = [];
    document.addEventListener("securitypolicyviolation", (e) => window.__csp.push(`${e.violatedDirective} ${String(e.blockedURI).slice(0, 60)}`));
  });
  return context;
}

function watch(page) {
  const errors = [];
  page.on("console", (m) => m.type() === "error" && errors.push(m.text().slice(0, 200)));
  page.on("pageerror", (e) => errors.push(`${e.name}: ${e.message.slice(0, 160)}`));
  return errors;
}

/** Accessible names, headings and language. */
function a11yChecks() {
  const out = [];
  const shown = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden" && !el.closest("[inert], dialog:not([open])");
  const text = (el) =>
    (el.getAttribute("aria-label") ?? "") ||
    (el.getAttribute("aria-labelledby") ?? "").split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? "").join("") ||
    [...(el.labels ?? [])].map((l) => l.textContent).join("") ||
    (el.tagName === "INPUT" && /submit|button/.test(el.type) ? el.value : "") ||
    el.textContent || el.querySelector("img[alt]")?.getAttribute("alt") || el.getAttribute("title") || "";
  const tag = (el) => `${el.tagName.toLowerCase()}${el.getAttribute("type") ? `[${el.getAttribute("type")}]` : ""}${el.getAttribute("name") ? `[name=${el.getAttribute("name")}]` : ""}`;
  for (const el of document.querySelectorAll("a[href], button, input:not([type=hidden]), select, textarea, summary")) {
    if (shown(el) && !text(el).trim()) out.push(`no accessible name: ${tag(el)}`);
  }
  for (const img of document.querySelectorAll("img:not([alt])")) if (shown(img)) out.push("image without alt");
  const h1 = [...document.querySelectorAll("h1")].filter(shown).length;
  if (h1 !== 1) out.push(`${h1} visible h1 headings`);
  if (!document.documentElement.lang) out.push("html has no lang");
  if (document.querySelectorAll("main").length !== 1) out.push(`${document.querySelectorAll("main").length} main landmarks`);
  for (const el of document.querySelectorAll("[tabindex]")) if (Number(el.getAttribute("tabindex")) > 0) out.push("positive tabindex");
  return out;
}

/** Tab through the page: every stop is visible, shows a focus style and follows the document order. */
async function keyboardChecks(page) {
  const out = [];
  const count = await page.evaluate(() => {
    document.activeElement?.blur();
    return [...document.querySelectorAll("a[href], button:not([disabled]), input:not([type=hidden]):not([disabled]), select, textarea, summary")].filter((el) => el.getClientRects().length).length;
  });
  let previous = null;
  for (let i = 0; i < Math.min(count, 25); i++) {
    await page.keyboard.press("Tab");
    const stop = await page.evaluate((prevIndex) => {
      const el = document.activeElement;
      if (!el || el === document.body) return null;
      const all = [...document.querySelectorAll("*")];
      const styled = (n) => {
        if (!n) return false;
        const s = getComputedStyle(n);
        return (s.outlineStyle !== "none" && parseFloat(s.outlineWidth) > 0) || s.boxShadow !== "none";
      };
      // Radios and checkboxes are often visually hidden; their label or next sibling shows the focus.
      const visibleFocus = styled(el) || styled(el.closest("label")) || styled(el.nextElementSibling);
      const index = all.indexOf(el);
      return { index, visibleFocus, backwards: prevIndex !== null && index < prevIndex, tag: `${el.tagName.toLowerCase()} ${el.getAttribute("href") ?? el.getAttribute("name") ?? ""}`.trim() };
    }, previous);
    if (!stop) continue;
    if (!stop.visibleFocus) out.push(`no visible focus: ${stop.tag}`);
    if (stop.backwards && !/^a #/.test(stop.tag)) out.push(`focus order goes backwards at ${stop.tag}`);
    previous = stop.index;
  }
  return [...new Set(out)];
}

async function pageChecks(candidate, admin, interviewId) {
  const pages = [
    { path: "/", user: null },
    { path: "/sign-in", user: null },
    { path: "/sign-in?error=rate_limited", user: null },
    { path: "/start", user: candidate },
    { path: "/capacity", user: candidate },
    { path: "/done", user: candidate },
    { path: "/no-such-page", user: candidate, status: 404 },
    { path: "/admin", user: admin, private: true },
    { path: "/admin/candidates", user: admin, private: true },
    { path: `/admin/candidates/${interviewId}`, user: admin, private: true },
    // Streamed under cache components, so the status is already 200 when the not-found screen renders (admins only).
    { path: `/admin/candidates/${randomUUID()}`, user: admin, label: "/admin/candidates/<unknown>", heading: "Page not found" },
    // Without an admin session every admin page shows the password page (same address, no admin data).
    { path: "/admin", user: candidate, label: "/admin (not an admin): password page", heading: "Admin" },
    { path: "/admin/candidates", user: null, label: "/admin/candidates (signed out): password page", heading: "Admin" },
    { path: "/admin-access", user: null, status: 404, label: "/admin-access (direct visit)" },
  ];
  for (const width of WIDTHS) {
    for (const p of pages) {
      const context = await newContext(width, p.user);
      const page = await context.newPage();
      const errors = watch(page);
      const label = `${p.label ?? p.path.replace(interviewId, "<fake>")} @${width}`;
      try {
        const res = await page.goto(`${BASE}${p.path}`, { waitUntil: "networkidle", timeout: 45_000 });
        await page.waitForSelector("h1", { timeout: 15_000 }).catch(() => {});
        await page.waitForTimeout(500);
        const dom = await page.evaluate(domChecks, width);
        const csp = await page.evaluate(() => window.__csp);
        // Pages that list real records: report counts only, never their text.
        const show = (list) => (p.private ? `${list.length}` : list.slice(0, 3).join(" | "));
        const expected = p.status ?? 200;
        const real = errors.filter((e) => !(expected === 404 && /status of 404/.test(e)));
        report(res.status() === expected, `${label} status`, `${res.status()}`);
        if (p.heading) report((await page.locator("h1").first().textContent())?.trim() === p.heading, `${label} shows "${p.heading}"`);
        report(!dom.hscroll, `${label} no horizontal scroll`);
        report(dom.clipped.length === 0, `${label} nothing cut off`, dom.clipped.length ? show(dom.clipped) : "");
        report(dom.overlaps.length === 0, `${label} no overlapping text`, dom.overlaps.length ? show(dom.overlaps) : "");
        report(real.length === 0 && csp.length === 0, `${label} no console or CSP errors`, [...(p.private && real.length ? [`${real.length} error(s)`] : real.slice(0, 2)), ...csp.slice(0, 2)].join(" | "));
        report(dom.contrast.length === 0, `${label} text contrast`, dom.contrast.length ? show(dom.contrast.map((c) => (typeof c === "string" ? c : JSON.stringify(c)))) : "");
        if (width === 390) report(dom.small.length === 0, `${label} touch targets`, dom.small.length ? show(dom.small.map((c) => (typeof c === "string" ? c : JSON.stringify(c)))) : "");
        const names = await page.evaluate(a11yChecks);
        report(names.length === 0, `${label} labels and landmarks`, names.slice(0, 4).join(" | "));
        if (width !== 768) {
          const keys = await keyboardChecks(page);
          report(keys.length === 0, `${label} keyboard focus`, p.private ? `${keys.length ? keys.length : ""}` : keys.slice(0, 3).join(" | "));
        }
      } catch (e) {
        report(false, `${label} loads`, e.message.split("\n")[0].slice(0, 160));
      } finally {
        await context.close();
      }
    }
  }
}

/**
 * The admin password gate in a real browser: password page, wrong password, right password (read from
 * ADMIN_PASSWORD, never printed), cookie flags, sign out. Requests carry a made-up IP so the audit rows
 * written here can be found and removed afterwards, and so a lockout never touches anyone else.
 */
const SMOKE_IP = `198.51.100.${1 + Math.floor(Math.random() * 250)}`;
const smokeIpHash = () => `ip:${createHmac("sha256", sessions.secret).update(`admin-audit|${SMOKE_IP}`).digest("hex").slice(0, 24)}`;

async function adminPasswordChecks(width = 1440) {
  const password = process.env.ADMIN_PASSWORD;
  if (!password) {
    report(false, "admin password gate", "ADMIN_PASSWORD is not set in .env.local");
    return;
  }
  const api = await fetch(`${BASE}/api/admin/overview`, { headers: { "x-real-ip": SMOKE_IP } });
  report(api.status === 404, "admin API without a session is refused", `${api.status}`);
  const forged = await fetch(`${BASE}/api/admin/overview`, { headers: { "x-real-ip": SMOKE_IP, cookie: `wf_admin=${Date.now() + 3_600_000}.${"A".repeat(43)}` } });
  report(forged.status === 404, "admin API with a forged cookie is refused", `${forged.status}`);
  const cross = await fetch(`${BASE}/api/admin-session`, { method: "POST", headers: { "x-real-ip": SMOKE_IP, origin: "https://evil.example", "content-type": "application/json" }, body: "{}" });
  report(cross.status === 403, "cross-site password POST refused", `${cross.status}`);

  const context = await newContext(width, null, { extraHTTPHeaders: { "x-real-ip": SMOKE_IP } });
  const page = await context.newPage();
  const errors = watch(page);
  const bodies = [];
  page.on("response", (r) => r.url().includes("/api/admin-session") && r.text().then((t) => bodies.push(t, JSON.stringify(r.headers())), () => {}));
  try {
    await page.goto(`${BASE}/admin/candidates`, { waitUntil: "networkidle" });
    const field = page.getByLabel("Password");
    report((await field.count()) === 1 && (await page.locator("main").innerText()).split(/\n/).filter(Boolean).length <= 5, "password page: one field, one button, no hints", (await page.locator("main").innerText()).replace(/\s+/g, " ").slice(0, 80));
    await field.fill(`${password}-not-it`);
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByText("That password did not work.").waitFor({ timeout: 10_000 });
    report(await page.getByText("That password did not work.").isVisible(), "wrong password: calm message, still on the password page");
    report((await context.cookies()).every((c) => c.name !== "wf_admin"), "wrong password sets no admin cookie");

    await field.fill(password);
    await page.getByRole("button", { name: "Continue" }).click();
    await page.waitForSelector("header nav[aria-label=Admin]", { timeout: 20_000 });
    report(page.url() === `${BASE}/admin/candidates` && (await page.locator("header nav[aria-label=Admin]").count()) === 1, "right password: the requested admin page opens");
    const cookie = (await context.cookies()).find((c) => c.name === "wf_admin");
    report(Boolean(cookie?.httpOnly && cookie.secure && cookie.sameSite === "Lax" && cookie.expires * 1000 - Date.now() > 11.9 * 3_600_000 && cookie.expires * 1000 - Date.now() <= 12 * 3_600_000), "admin cookie is HttpOnly, Secure, SameSite=Lax, 12 hours", cookie ? `httpOnly=${cookie.httpOnly} secure=${cookie.secure} sameSite=${cookie.sameSite}` : "not set");
    const apiWith = await page.evaluate(() => fetch("/api/admin/overview").then((r) => r.status));
    report(apiWith === 200, "admin API accepts the password session", `${apiWith}`);

    await page.getByRole("button", { name: /^Account/ }).click();
    await Promise.all([page.waitForURL(`${BASE}/admin`), page.getByRole("menuitem", { name: "Sign out" }).click()]);
    await page.getByLabel("Password").waitFor({ timeout: 15_000 });
    report((await context.cookies()).every((c) => c.name !== "wf_admin"), "sign out clears the admin cookie and shows the password page");
    const html = await page.content();
    report(![html, ...bodies].some((t) => t.includes(password)), "the password is in no page or response");
    // The wrong attempt's 401 is expected (the browser logs every failed request); nothing else may appear.
    const real = errors.filter((e) => !/status of 401/.test(e));
    report(real.length === 0, "no console errors on the password page", real.slice(0, 2).join(" | "));
    const rows = await sessions.sql`select action from admin_audit where actor_email = 'admin-password' and target = ${smokeIpHash()} order by created_at`;
    const actions = rows.map((r) => r.action).join(",");
    report(actions === "admin_login_failed,admin_login,admin_sign_out", "audit log: failure, login, sign out (actor admin-password, IP hash)", actions);
  } catch (e) {
    report(false, "admin password gate", e.message.split(/\n/)[0].slice(0, 160));
  } finally {
    await context.close();
    await sessions.sql`delete from admin_audit where actor_email = 'admin-password' and target = ${smokeIpHash()}`.catch(() => report(false, "cleanup of admin password audit rows"));
  }
}

/**
 * "Continue with Google" must still leave for Google under the CSP, with scripts and as a plain form
 * post. This uses its own browser in which Google's host resolves to a closed local port, so nothing
 * from the browser reaches Google (redirects are not interceptable, hence the resolver rule).
 */
async function signInRedirect() {
  const offline = await chromium.launch({ executablePath: process.env.PW_EXECUTABLE || undefined, args: ["--host-resolver-rules=MAP accounts.google.com 127.0.0.1:1"] });
  try {
    for (const javaScriptEnabled of [true, false]) {
      const context = await offline.newContext({ javaScriptEnabled });
      await context.route("**/api/visit", (route) => route.fulfill({ status: 204 }));
      const page = await context.newPage();
      const errors = watch(page);
      const left = [];
      page.on("request", (r) => r.url().startsWith("https://accounts.google.com/") && left.push(new URL(r.url()).pathname));
      const label = `Continue with Google ${javaScriptEnabled ? "with" : "without"} scripts`;
      try {
        await page.goto(`${BASE}/sign-in`, { waitUntil: "networkidle", timeout: 45_000 });
        await page.getByRole("button", { name: /Continue with Google/ }).click();
        for (let i = 0; i < 100 && !left.length; i++) await page.waitForTimeout(300);
        const blocked = errors.filter((e) => /Content Security Policy|form-action/i.test(e));
        report(left.length > 0 && blocked.length === 0, `${label} leaves for Google's sign-in, allowed by the CSP`, blocked[0] ?? (left.length ? "" : errors.slice(0, 2).join(" | ")));
      } catch (e) {
        report(false, label, e.message.split("\n")[0].slice(0, 160));
      } finally {
        await context.close();
      }
    }
  } finally {
    await offline.close();
  }
}

/** The interview room's sound check under the security headers: voice worker, WebAssembly, microphone. */
async function soundCheck(candidate) {
  const context = await newContext(1440, candidate, { permissions: ["microphone"] });
  const page = await context.newPage();
  const errors = watch(page);
  let uploads = 0;
  // No speech-to-text: audio uploads are acknowledged inside the browser.
  await page.route("**/api/interviews/*/answer-audio", async (route) => {
    uploads += 1;
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ received: true, tail: "complete" }) });
  });
  await page.addInitScript(() => {
    window.__voice = { workers: 0, types: [], mic: 0, micError: null, audio: 0 };
    const Real = window.Worker;
    window.Worker = class extends Real {
      constructor(url, options) {
        super(url, options);
        window.__voice.workers += 1;
        window.__worker = this;
        this.addEventListener("message", (e) => {
          const type = e.data?.type;
          if (type === "audio" && e.data.id === 999999) window.__voice.audio = e.data.samples?.length ?? 0;
          if (type && !window.__voice.types.includes(type)) window.__voice.types.push(type);
        });
        this.addEventListener("error", () => window.__voice.types.push("worker_error"));
      }
    };
    const media = navigator.mediaDevices;
    const real = media.getUserMedia.bind(media);
    media.getUserMedia = (c) => real(c).then((s) => ((window.__voice.mic += s.getAudioTracks().length), s), (e) => {
      window.__voice.micError = e.name;
      throw e;
    });
  });
  try {
    await page.goto(`${BASE}/interview`, { waitUntil: "domcontentloaded", timeout: 45_000 });
    await page.waitForSelector("[data-sound-check]", { timeout: 30_000 });
    report(true, "sound check screen shows");
    report(await page.evaluate(() => window.isSecureContext && Boolean(navigator.mediaDevices) && document.featurePolicy?.allowsFeature("microphone") !== false && document.featurePolicy?.allowsFeature("camera") !== false), "microphone and camera allowed by Permissions-Policy");
    // The model download is large; give it time.
    await page.waitForFunction(() => window.__voice.types.includes("ready") || window.__voice.types.includes("failed") || window.__voice.types.includes("worker_error"), null, { timeout: 420_000, polling: 1000 }).catch(() => {});
    const types = await page.evaluate(() => window.__voice.types);
    report(types.includes("ready"), "Kokoro worker and WebAssembly load under the CSP", types.join(","));
    if (types.includes("ready")) {
      await page.evaluate(() => window.__worker.postMessage({ type: "speak", id: 999999, text: "This is a short test sentence.", slow: false }));
      await page.waitForFunction(() => window.__voice.audio > 0 || window.__voice.types.includes("speak_error"), null, { timeout: 120_000 }).catch(() => {});
      const samples = await page.evaluate(() => window.__voice.audio);
      report(samples > 10_000, "Kokoro synthesizes speech", `${samples} samples`);
    }
    await page.getByRole("button", { name: /^(Start|Continue)/ }).click();
    await page.waitForSelector("[data-sound-check]", { state: "detached", timeout: 60_000 }).catch(() => {});
    await page.waitForFunction(() => document.querySelector("[data-call]")?.getAttribute("data-stage") === "listening", null, { timeout: 60_000 }).catch(() => {});
    const after = await page.evaluate(() => ({ ...window.__voice, stage: document.querySelector("[data-call]")?.getAttribute("data-stage"), micState: document.querySelector("[data-call]")?.getAttribute("data-mic"), check: Boolean(document.querySelector("[data-sound-check]")), csp: window.__csp }));
    report(after.mic > 0 && !after.micError, "microphone opens", after.micError ?? `${after.mic} track(s), mic ${after.micState}`);
    report(!after.check && after.stage === "listening", "interview starts: speaks the first line, then listens", `stage ${after.stage}; ${uploads} audio upload(s) answered in the browser`);
    report(after.csp.length === 0, "no CSP violations in the room", after.csp.slice(0, 3).join(" | "));
    report(errors.length === 0, "no console errors in the room", errors.slice(0, 3).join(" | "));
  } catch (e) {
    report(false, "sound check", e.message.split("\n")[0].slice(0, 200));
    if (errors.length) console.log(`     console: ${errors.slice(0, 3).join(" | ")}`);
  } finally {
    await context.close();
  }
}

try {
  await startServer();
  const candidate = await sessions.user("candidate");
  const admin = await sessions.user("admin");
  browser = await chromium.launch({
    executablePath: process.env.PW_EXECUTABLE || undefined,
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required"],
  });
  // A typed-track interview without a resume starts with a fixed introduction: no model call.
  const started = await fetch(`${BASE}/api/interviews`, {
    method: "POST",
    headers: { cookie: `${SESSION_COOKIE}=${await sessions.token(candidate)}`, origin: BASE, "content-type": "application/json" },
    body: JSON.stringify({ trackId: "backend", level: "junior" }),
  });
  const interview = await started.json();
  report(started.status === 200, "a test session starts an interview", `${started.status}${interview.code ? ` ${interview.code}` : ""}`);
  if (!only || only === "security") {
    await securityChecks(candidate);
    await signInRedirect();
  }
  if (!only || only === "security" || only === "admin") await adminPasswordChecks();
  if (!only || only === "pages") await pageChecks(candidate, admin, interview.interviewId);
  if (!only || only === "soundcheck") await soundCheck(candidate);
} catch (e) {
  report(false, "smoke run", e.message.slice(0, 300));
} finally {
  await browser?.close().catch(() => {});
  if (visitIds.length) await sessions.sql`delete from visits where anon_id::text in ${sessions.sql(visitIds)}`.catch(() => {});
  await sessions.cleanup().catch(() => report(false, "cleanup of test rows"));
  server?.kill();
}
console.log(`${failures ? "FAIL" : "PASS"} smoke: ${failures} failure(s)`);
process.exitCode = failures ? 1 : 0;
