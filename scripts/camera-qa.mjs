// Camera self-view QA in the real interview room (phase 3B), with Chromium's fake camera and microphone.
// No screenshots, recordings or files: DOM, network and console checks only, printed as PASS/FAIL lines.
// Starts `next start` itself with a throwaway AUTH_SECRET and a fake user (removed afterwards). Never calls
// the LLM or speech-to-text: a typed-track interview starts with a fixed introduction, audio uploads are
// answered inside the browser, and the in-browser voice model download is blocked (clips are used).
//
// Per width (1440, 768, 390): camera off by default; on in the sound check (mirrored, muted, inline,
// fake frames playing); layout (side by side / interviewer larger / stacked with the interviewer on top);
// Start; off and on again from the bottom bar; "unplugged" (track ended) -> person icon, no error screen;
// captions one line with reduced motion; Leave -> every camera track stopped. Then: camera busy, no camera
// and camera denied (the browser's errors injected: the headless shell has no permission prompt). Throughout: no request carries video or images, the recorder only
// ever sees audio, no canvas or frame-capture API is called, no console errors.
//
// Usage: npm run build && npm run qa:camera     Env: PW_EXECUTABLE, CAMERA_QA_PORT (default 3933), WIDTHS.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { chromium } from "playwright";
import { SESSION_COOKIE, createTestSessions } from "./test-session.mjs";

if (existsSync(".env.local")) process.loadEnvFile(".env.local");
if (!existsSync(".next/BUILD_ID")) {
  console.log("FAIL camera QA: no production build (run npm run build first)");
  process.exit(1);
}

const PORT = Number(process.env.CAMERA_QA_PORT ?? 3933);
const BASE = `http://localhost:${PORT}`;
const WIDTHS = (process.env.WIDTHS ?? "1440,768,390").split(",").map(Number);
const HEIGHTS = { 1440: 900, 768: 1024, 390: 844 };
const MEDIA_ARGS = ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required"];

let failures = 0;
const report = (ok, name, detail = "") => {
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
};

const sessions = createTestSessions(process.env.DATABASE_URL);
let server;
const browsers = [];

async function startServer() {
  const env = { ...process.env, NODE_ENV: "production", AUTH_SECRET: sessions.secret, AUTH_TRUST_HOST: "true", AUTH_URL: "" };
  server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(PORT)], { env, stdio: ["ignore", "pipe", "pipe"] });
  for (let i = 0; i < 100; i++) {
    if (server.exitCode !== null) break;
    if (await fetch(`${BASE}/sign-in`).then((r) => r.ok, () => false)) return;
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error("server did not start");
}

/** Wraps the media and capture APIs before any page script runs, to see what the page really uses. */
function instrument(fail) {
  window.__cam = { gum: [], tracks: [], recorderKinds: [], capture: [] };
  const media = navigator.mediaDevices;
  const real = media.getUserMedia.bind(media);
  media.getUserMedia = async (c) => {
    window.__cam.gum.push({ audio: Boolean(c?.audio), video: Boolean(c?.video) });
    if (c?.video && fail) throw new DOMException("fake", fail);
    const s = await real(c);
    for (const t of s.getTracks()) window.__cam.tracks.push(t);
    return s;
  };
  const RealRecorder = window.MediaRecorder;
  if (RealRecorder) {
    window.MediaRecorder = class extends RealRecorder {
      constructor(stream, options) {
        window.__cam.recorderKinds.push(...stream.getTracks().map((t) => t.kind));
        super(stream, options);
      }
    };
  }
  const watchCall = (obj, name) => {
    const orig = obj?.[name];
    if (typeof orig !== "function") return;
    obj[name] = function (...args) {
      window.__cam.capture.push(name);
      return orig.apply(this, args);
    };
  };
  watchCall(HTMLCanvasElement.prototype, "toDataURL");
  watchCall(HTMLCanvasElement.prototype, "toBlob");
  watchCall(HTMLCanvasElement.prototype, "captureStream");
  watchCall(HTMLMediaElement.prototype, "captureStream");
  watchCall(CanvasRenderingContext2D.prototype, "drawImage");
  watchCall(CanvasRenderingContext2D.prototype, "getImageData");
  watchCall(HTMLVideoElement.prototype, "requestVideoFrameCallback");
  if (window.ImageCapture) window.ImageCapture = class { constructor() { window.__cam.capture.push("ImageCapture"); } };
  if (window.RTCPeerConnection) {
    const Real = window.RTCPeerConnection;
    window.RTCPeerConnection = class extends Real { constructor(...a) { window.__cam.capture.push("RTCPeerConnection"); super(...a); } };
  }
}

async function roomContext(browser, width, user, { fail, reducedMotion = "no-preference", permissions } = {}) {
  const context = await browser.newContext({ viewport: { width, height: HEIGHTS[width] ?? 900 }, reducedMotion, ...(permissions ? { permissions } : {}) });
  await context.addCookies([{ name: SESSION_COOKIE, value: await sessions.token(user), url: BASE, httpOnly: true, sameSite: "Lax" }]);
  await context.route("**/api/visit", (r) => r.fulfill({ status: 204 }));
  // No speech-to-text and no model: uploads are answered here; the voice model download is skipped.
  await context.route("**/api/interviews/*/answer-audio**", (r) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ received: true, tail: "complete" }) }));
  await context.route(/huggingface\.co|hf\.co|cdn\.jsdelivr\.net/, (r) => r.abort());
  await context.addInitScript(instrument, fail ?? null);
  const page = await context.newPage();
  const errors = [];
  page.on("console", (m) => m.type() === "error" && errors.push(m.text().slice(0, 160)));
  page.on("pageerror", (e) => errors.push(`${e.name}: ${e.message.slice(0, 120)}`));
  const requests = [];
  page.on("request", (req) => {
    const body = req.postDataBuffer();
    requests.push({ url: req.url().replace(BASE, ""), method: req.method(), type: req.headers()["content-type"] ?? "", bytes: body?.length ?? 0 });
  });
  return { context, page, errors, requests };
}

async function startInterview(user) {
  const res = await fetch(`${BASE}/api/interviews`, {
    method: "POST",
    headers: { cookie: `${SESSION_COOKIE}=${await sessions.token(user)}`, origin: BASE, "content-type": "application/json" },
    body: JSON.stringify({ trackId: "backend", level: "junior" }),
  });
  return res.status;
}

const cameraState = (page) => page.evaluate(() => document.querySelector("[data-call]")?.getAttribute("data-camera"));
const cameraTracks = (page) => page.evaluate(() => window.__cam.tracks.filter((t) => t.kind === "video").map((t) => t.readyState));

function privacyChecks(label, requests, cam) {
  // The anonymous visit ping (a path, answered inside the browser here) is the only other body allowed.
  const media = requests.filter((r) => /^(video|image)\//i.test(r.type) || (r.bytes > 0 && !/answer-audio|\/leave|\/api\/interviews$|\/api\/visit$/.test(r.url)));
  report(media.length === 0, `${label} no request carries video or images`, media.slice(0, 3).map((r) => `${r.method} ${r.url} ${r.type} ${r.bytes}B`).join(" | "));
  const posts = requests.filter((r) => r.method !== "GET").map((r) => `${r.method} ${r.url.replace(/[0-9a-f-]{36}/g, "<id>")}`);
  report(posts.every((p) => /answer-audio|\/leave$|\/api\/visit$/.test(p)), `${label} only audio answers and leave are sent`, [...new Set(posts)].join(", ") || "none");
  report(cam.recorderKinds.every((k) => k === "audio"), `${label} the recorder only ever gets audio`, [...new Set(cam.recorderKinds)].join(",") || "no recorder");
  report(cam.capture.length === 0, `${label} no canvas, frame capture or peer connection used`, cam.capture.join(","));
}

async function tileLayout(page) {
  return page.evaluate(() => {
    const box = (s) => document.querySelector(s)?.firstElementChild?.getBoundingClientRect();
    const a = box('[data-tile="interviewer"]');
    const b = box('[data-tile="you"]');
    return { a: a && { x: a.x, y: a.y, w: a.width, h: a.height }, b: b && { x: b.x, y: b.y, w: b.width, h: b.height }, hscroll: document.documentElement.scrollWidth > window.innerWidth };
  });
}

async function roomRun(browser, width, user) {
  const label = `@${width}`;
  report((await startInterview(user)) === 200, `${label} interview starts`);
  const { context, page, errors, requests } = await roomContext(browser, width, user, { reducedMotion: width === 390 ? "reduce" : "no-preference" });
  try {
    await page.goto(`${BASE}/interview`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("[data-sound-check]", { timeout: 30_000 });
    const off = await page.evaluate(() => ({ cam: document.querySelector("[data-call]")?.getAttribute("data-camera"), video: Boolean(document.querySelector("video")), asked: window.__cam.gum.filter((g) => g.video).length }));
    report(off.cam === "off" && !off.video && off.asked === 0, `${label} camera off by default, nothing asked`, JSON.stringify(off));
    report(await page.getByText("Your camera is only shown to you. It is not recorded or sent anywhere.").isVisible(), `${label} privacy line next to the toggle`);

    await page.getByRole("button", { name: "Turn on camera" }).click();
    await page.waitForFunction(() => document.querySelector("video[data-self-view]")?.videoWidth > 0, null, { timeout: 15_000 });
    const v = await page.evaluate(() => {
      const el = document.querySelector("video[data-self-view]");
      return { inline: el.playsInline, muted: el.muted, transform: `${getComputedStyle(el).transform} / scale ${getComputedStyle(el).scale}`, playing: !el.paused, frames: el.videoWidth, inYou: Boolean(el.closest('[data-tile="you"]')), audio: el.srcObject.getAudioTracks().length };
    });
    report(v.inline && v.muted && v.inYou && v.audio === 0, `${label} self-view: inline, muted, in the You tile, video only`, JSON.stringify({ inline: v.inline, muted: v.muted, audio: v.audio }));
    report(/^matrix\(-1, 0, 0, 1|scale -1 1$/.test(v.transform), `${label} self-view is mirrored`, v.transform);
    report(v.playing && v.frames > 0, `${label} fake camera frames play`, `${v.frames}px wide`);

    const layout = await tileLayout(page);
    const side = layout.a && layout.b && Math.abs(layout.a.y + layout.a.h / 2 - (layout.b.y + layout.b.h / 2)) < 2 && layout.b.x > layout.a.x;
    const stacked = layout.a && layout.b && layout.b.y > layout.a.y + layout.a.h - 1;
    const layoutOk = width >= 1024 ? side && layout.a.w > layout.b.w * 1.3 : width >= 640 ? side && Math.abs(layout.a.w - layout.b.w) < 2 : stacked;
    report(Boolean(layoutOk) && !layout.hscroll, `${label} layout (${width >= 1024 ? "interviewer larger" : width >= 640 ? "two equal tiles" : "stacked, interviewer on top"})`, JSON.stringify({ a: layout.a && [Math.round(layout.a.w), Math.round(layout.a.h)], b: layout.b && [Math.round(layout.b.w), Math.round(layout.b.h)], hscroll: layout.hscroll }));

    await page.getByRole("button", { name: /^Start/ }).click();
    await page.waitForSelector("[data-sound-check]", { state: "detached", timeout: 60_000 });
    report((await cameraState(page)) === "on", `${label} camera stays on after Start`);

    const toggle = page.getByRole("button", { name: "Camera", exact: true });
    report((await toggle.getAttribute("aria-pressed")) === "true" && (await toggle.getAttribute("title")) === "Your camera is only shown to you. It is not recorded or sent anywhere.", `${label} bottom-bar camera toggle with the privacy line`);
    await toggle.click();
    await page.waitForFunction(() => !document.querySelector("video[data-self-view]"));
    report((await cameraTracks(page)).every((s) => s === "ended") && (await cameraState(page)) === "off", `${label} turning off stops the camera track`, (await cameraTracks(page)).join(","));
    await toggle.click();
    await page.waitForSelector("video[data-self-view]", { timeout: 15_000 });

    // Unplugged mid-interview: the track ends (simulated by firing the event the browser fires).
    await page.evaluate(() => document.querySelector("video[data-self-view]").srcObject.getVideoTracks()[0].dispatchEvent(new Event("ended")));
    await page.waitForFunction(() => !document.querySelector("video[data-self-view]"));
    const lost = await page.evaluate(() => ({ cam: document.querySelector("[data-call]")?.getAttribute("data-camera"), status: document.querySelector('[data-tile="you"] figure > p, [data-tile="you"] > p')?.textContent, panel: Boolean(document.querySelector('[data-call] [role="status"].bg-sage')), icon: Boolean(document.querySelector('[data-tile="you"] svg')) }));
    report(lost.cam === "lost" && lost.icon && !lost.panel, `${label} unplugged: person icon, no error screen`, JSON.stringify(lost));
    report((await cameraTracks(page)).every((s) => s === "ended"), `${label} unplugged: tracks stopped`);

    // Captions: one line below the tiles; under reduced motion no fade animation.
    await page.getByRole("button", { name: "Captions" }).click();
    const cap = await page.evaluate(() => {
      const el = document.querySelector("[data-caption]");
      return el && { below: el.getBoundingClientRect().top >= document.querySelector('[data-tile="you"]').getBoundingClientRect().bottom - 1, transition: getComputedStyle(el).transitionDuration };
    });
    report(Boolean(cap?.below), `${label} caption sits below the tiles`, JSON.stringify(cap));
    if (width === 390) report(parseFloat(cap?.transition ?? "1") < 0.01, `${label} reduced motion: caption does not animate`, cap?.transition);

    await toggle.click();
    await page.waitForSelector("video[data-self-view]", { timeout: 15_000 });
    await page.locator("[data-leave]").click();
    await page.getByRole("button", { name: "Leave", exact: true }).last().click();
    await page.waitForSelector("[data-call]", { state: "detached", timeout: 20_000 });
    const after = await cameraTracks(page);
    report(after.length > 0 && after.every((s) => s === "ended"), `${label} Leave stops every camera track`, after.join(","));
    privacyChecks(label, requests, await page.evaluate(() => window.__cam));
    report(errors.length === 0, `${label} no console errors`, errors.slice(0, 2).join(" | "));
  } catch (e) {
    report(false, `${label} room`, e.message.split("\n")[0].slice(0, 200));
  } finally {
    await context.close();
  }
}

async function failureRun(browser, user, name, label, expected) {
  report((await startInterview(user)) === 200, `${label} interview starts`);
  const { context, page, errors, requests } = await roomContext(browser, 390, user, { fail: name });
  try {
    await page.goto(`${BASE}/interview`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector("[data-sound-check]", { timeout: 30_000 });
    await page.getByRole("button", { name: "Turn on camera" }).click();
    await page.waitForFunction((s) => document.querySelector("[data-call]")?.getAttribute("data-camera") === s, expected, { timeout: 15_000 });
    const s = await page.evaluate(() => ({ note: document.querySelector("#camera-privacy")?.textContent, video: Boolean(document.querySelector("video")), start: Boolean([...document.querySelectorAll("button")].find((b) => /^Start/.test(b.textContent))) }));
    report(!s.video && s.start && /works without it/.test(s.note ?? ""), `${label} calm note, person icon, Start still there`, s.note);
    await page.getByRole("button", { name: /^Start/ }).click();
    await page.waitForSelector("[data-sound-check]", { state: "detached", timeout: 60_000 });
    report((await page.evaluate(() => document.querySelector("[data-call]")?.getAttribute("data-stage"))) !== null, `${label} the interview starts without the camera`);
    await page.locator("[data-leave]").click();
    await page.getByRole("button", { name: "Leave", exact: true }).last().click();
    await page.waitForSelector("[data-call]", { state: "detached", timeout: 20_000 });
    privacyChecks(label, requests, await page.evaluate(() => window.__cam));
    report(errors.length === 0, `${label} no console errors`, errors.slice(0, 2).join(" | "));
  } catch (e) {
    report(false, label, e.message.split("\n")[0].slice(0, 200));
  } finally {
    await context.close();
  }
}

try {
  await startServer();
  const user = await sessions.user("candidate");
  const exe = process.env.PW_EXECUTABLE || undefined;
  const fake = await chromium.launch({ executablePath: exe, args: MEDIA_ARGS });
  browsers.push(fake);
  for (const width of WIDTHS) await roomRun(fake, width, user);
  // A second fake person for the failure runs (starting interviews is rate limited per person).
  const other = await sessions.user("admin");
  await failureRun(fake, other, "NotReadableError", "camera busy (in use by another app)", "busy");
  await failureRun(fake, other, "NotFoundError", "no camera", "unavailable");
  // The headless shell has no permission prompt (without the fake UI flag getUserMedia is NotSupportedError,
  // with it everything is granted), so a denial is the browser's NotAllowedError, injected like the others.
  await failureRun(fake, other, "NotAllowedError", "camera denied", "denied");
} catch (e) {
  report(false, "camera QA run", e.message.slice(0, 300));
} finally {
  for (const b of browsers) await b.close().catch(() => {});
  await sessions.cleanup().catch(() => report(false, "cleanup of test rows"));
  server?.kill();
}
console.log(`${failures ? "FAIL" : "PASS"} camera QA: ${failures} failure(s)`);
process.exitCode = failures ? 1 : 0;
