// Visual QA for the 3D interviewer avatar, using the dev-only /dev/candidate-preview route.
// 1. Avatar lab: every pose (states, mouth levels, gestures, expressions, blink, reduced motion,
//    config variants) frozen, at 1440 / 768 / 390 px. Element screenshots of the stage and the phone
//    bubble, plus one contact sheet per width (all poses in one image) for review.
// 2. Interview room with the avatar forced on: room, thinking and speaking states at the same widths,
//    with the shared DOM checks (scroll, overlap, clipping, contrast, console errors, touch targets).
// Checks: the stage actually rendered the avatar (WebGL), no console errors, the bottom edge of the
// stage fades into the page (nothing below the stomach), and the canvas is aria-hidden.
//
// Usage: npm run qa:avatar   (needs `npm run dev`; BASE_URL defaults to http://localhost:3000)
// Optional: PW_EXECUTABLE=<path to a Chromium/headless shell>. Software GL (SwiftShader) is enabled.
import { mkdirSync, readFileSync } from "node:fs";
import { chromium } from "playwright";
import { domChecks } from "./qa-checks.mjs";

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const OUT = process.env.OUT ?? ".qa/avatar";
const WIDTHS = process.env.WIDTHS ? process.env.WIDTHS.split(",").map(Number) : [1440, 768, 390];
const HEIGHT = { 1440: 900, 1024: 768, 768: 1024, 390: 844 };
const POSES = (process.env.POSES ?? "idle,listening,thinking,speaking,mouth-0,mouth-35,mouth-70,mouth-100,gesture-rest,gesture-open_palm,gesture-emphasis,expr-neutral,expr-warm,expr-curious,expr-thoughtful,blink,reduced,hair-bun,hair-ponytail").split(",").filter(Boolean);
const ROOMS = (process.env.ROOMS ?? "room,thinking,speaking").split(",").filter(Boolean);
const GL_ARGS = ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"];

mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch({ args: GL_ARGS, ...(process.env.PW_EXECUTABLE ? { executablePath: process.env.PW_EXECUTABLE } : {}) });
let problems = 0;
const report = [];

// Which GL does this browser give us?
{
  const p = await browser.newPage();
  const gl = await p.evaluate(() => {
    const c = document.createElement("canvas");
    const g = c.getContext("webgl2") || c.getContext("webgl");
    if (!g) return "none";
    const d = g.getExtension("WEBGL_debug_renderer_info");
    return d ? String(g.getParameter(d.UNMASKED_RENDERER_WEBGL)) : "webgl (renderer hidden)";
  });
  console.log(`WebGL renderer: ${gl}`);
  await p.close();
  if (gl === "none") {
    console.log("WebGL is not available in this browser: no avatar screenshots can be taken.");
    await browser.close();
    process.exit(2);
  }
}

/** Mean color of the bottom 2% rows of a screenshot, decoded in the page (no image libraries). */
async function bottomEdge(page, png) {
  return page.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.width;
    c.height = img.height;
    const ctx = c.getContext("2d");
    ctx.drawImage(img, 0, 0);
    const rows = Math.max(2, Math.round(img.height * 0.02));
    const d = ctx.getImageData(0, img.height - rows, img.width, rows).data;
    let maxDiff = 0;
    const paper = [246, 243, 238];
    for (let i = 0; i < d.length; i += 4) maxDiff = Math.max(maxDiff, Math.abs(d[i] - paper[0]) + Math.abs(d[i + 1] - paper[1]) + Math.abs(d[i + 2] - paper[2]));
    return maxDiff;
  }, png.toString("base64"));
}

/** Wait until the visible stage under `selector` has drawn its first avatar frame (or fell back to the orb). */
async function waitReady(page, selector) {
  await page.locator(`${selector} [data-renderer]`).locator("visible=true").first().waitFor({ timeout: 20000 });
  await page
    .waitForFunction(
      (sel) => {
        const el = [...document.querySelectorAll(`${sel} [data-renderer]`)].find((e) => e.getClientRects().length > 0);
        return el && (el.getAttribute("data-ready") === "true" || el.getAttribute("data-renderer") === "orb");
      },
      selector,
      { timeout: 30000 },
    )
    .catch(() => {});
  await page.waitForTimeout(900); // fade-in
}

const shots = {};
for (const width of WIDTHS) {
  shots[width] = [];
  const ctx = await browser.newContext({ viewport: { width, height: HEIGHT[width] }, deviceScaleFactor: 1 });
  for (const pose of POSES) {
    const page = await ctx.newPage();
    const errors = [];
    page.on("console", (m) => m.type() === "error" && errors.push(m.text().slice(0, 160)));
    page.on("pageerror", (e) => errors.push(`pageerror: ${String(e.message).slice(0, 160)}`));
    await page.goto(`${BASE}/dev/candidate-preview?view=avatar&pose=${pose}&freeze=1`, { waitUntil: "networkidle" });
    await waitReady(page, "[data-testid=avatar-stage]");
    await waitReady(page, "[data-testid=avatar-bubble]");
    const stage = page.locator("[data-testid=avatar-stage] [data-renderer]");
    const info = await stage.evaluate((el) => ({ renderer: el.getAttribute("data-renderer"), ready: el.getAttribute("data-ready"), canvasHidden: el.querySelector("canvas")?.closest("[aria-hidden=true]") != null }));
    const file = `${OUT}/${pose}-${width}.png`;
    const png = await stage.screenshot({ path: file });
    const bubbleFile = `${OUT}/${pose}-${width}-bubble.png`;
    await page.locator("[data-testid=avatar-bubble] [data-renderer]").screenshot({ path: bubbleFile });
    const edge = await bottomEdge(page, png);
    const issues = [];
    if (info.renderer !== "avatar" || info.ready !== "true") issues.push(`stage did not render the avatar (${info.renderer}, ready=${info.ready})`);
    if (!info.canvasHidden) issues.push("canvas is not aria-hidden");
    if (edge > 12) issues.push(`bottom edge not faded into the page (max color diff ${edge})`);
    issues.push(...errors.map((e) => `console: ${e}`));
    problems += issues.length;
    report.push({ kind: "pose", name: pose, width, file, issues });
    shots[width].push({ pose, file });
    await page.close();
  }

  // Interview room with the avatar on.
  for (const room of ROOMS) {
    const page = await ctx.newPage();
    const errors = [];
    page.on("console", (m) => m.type() === "error" && errors.push(m.text().slice(0, 160)));
    page.on("pageerror", (e) => errors.push(`pageerror: ${String(e.message).slice(0, 160)}`));
    const view = room === "speaking" ? "room&stage=speaking" : room;
    await page.goto(`${BASE}/dev/candidate-preview?view=${view}&avatar=on`, { waitUntil: "networkidle" });
    await waitReady(page, width >= 1024 ? "aside" : "main");
    const file = `${OUT}/room-${room}-${width}.png`;
    await page.screenshot({ path: file, fullPage: false });
    const checks = await page.evaluate(domChecks, width);
    const contexts = await page.evaluate(() => [...document.querySelectorAll("[data-renderer=avatar] canvas")].length);
    const issues = [
      ...(checks.hscroll ? ["horizontal scroll"] : []),
      ...checks.overlaps.map((o) => `overlap: ${JSON.stringify(o).slice(0, 120)}`),
      ...checks.clipped.map((o) => `clipped: ${JSON.stringify(o).slice(0, 120)}`),
      ...checks.small.map((o) => `small target: ${JSON.stringify(o).slice(0, 120)}`),
      ...checks.contrast.map((o) => `contrast: ${JSON.stringify(o).slice(0, 120)}`),
      ...(contexts !== 1 ? [`expected exactly one avatar canvas, found ${contexts}`] : []),
      ...errors.map((e) => `console: ${e}`),
    ];
    problems += issues.length;
    report.push({ kind: "room", name: room, width, file, issues });
    await page.close();
  }
  await ctx.close();
}

// Contact sheets: every pose for one width in a single image (stage and bubble).
for (const width of WIDTHS) {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1 });
  const cells = shots[width]
    .map(({ pose, file }) => {
      const b64 = readFileSync(file).toString("base64");
      const bubble = readFileSync(file.replace(".png", "-bubble.png")).toString("base64");
      return `<figure><img class="s" src="data:image/png;base64,${b64}"><figcaption><img class="b" src="data:image/png;base64,${bubble}">${pose}</figcaption></figure>`;
    })
    .join("");
  await page.setContent(
    `<style>body{margin:0;background:#f6f3ee;font:13px Inter,system-ui;color:#10231c}main{display:grid;grid-template-columns:repeat(5,1fr);gap:8px;padding:8px}figure{margin:0}img.s{width:100%;display:block}figcaption{display:flex;align-items:center;gap:6px}img.b{width:28px;height:28px}</style><main>${cells}</main>`,
  );
  await page.screenshot({ path: `${OUT}/sheet-${width}.png`, fullPage: true });
  await page.close();
}

await browser.close();
for (const r of report) {
  console.log(`${r.issues.length ? "ISSUES" : "ok    "} ${r.kind.padEnd(4)} ${r.name.padEnd(18)} ${String(r.width).padStart(4)}  ${r.file}`);
  for (const i of r.issues) console.log(`         - ${i}`);
}
console.log(`\n${problems} problem(s)`);
process.exit(problems ? 1 : 0);
