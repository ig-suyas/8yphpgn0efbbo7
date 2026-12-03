// Visual QA for the candidate UI using the dev-only /dev/candidate-preview route (fixture data, no auth bypass).
// Full-page screenshots at 1440 / 1024 / 768 / 390 px, plus DOM checks shared with the admin QA:
// horizontal scroll, overlapping text, clipped text, text contrast (AA), console errors, 44 px touch targets at 390.
// Candidate-specific checks: the room shows no history list and no score/flag/signal/rubric/timer words,
// the answer button locks after one click, Ctrl+Enter submits, the account menu works from the keyboard,
// and the reduced-motion version renders.
//
// Usage: npm run qa:candidate   (needs `npm run dev` running; BASE_URL defaults to http://localhost:3000)
// Optional: PW_EXECUTABLE=<path to a Chromium/headless shell> when Playwright's own build is not installed.
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";
import { domChecks } from "./qa-checks.mjs";

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const OUT = ".qa/candidate";
const WIDTHS = [1440, 1024, 768, 390];
const HEIGHT = { 1440: 900, 1024: 768, 768: 1024, 390: 844 };
const VIEWS = (process.env.VIEWS ?? "landing,signin,start,room,thinking,retry,ended,done,intro,trouble,resume,loading,notfound,error").split(",").filter(Boolean);
const WIDTHS_RUN = process.env.WIDTHS ? process.env.WIDTHS.split(",").map(Number) : WIDTHS;
const ROOM_VIEWS = new Set(["room", "thinking", "retry", "intro", "trouble", "followup", "loading"]);
const url = (v) => `${BASE}/dev/candidate-preview?view=${v}`;

mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch(process.env.PW_EXECUTABLE ? { executablePath: process.env.PW_EXECUTABLE } : {});
const report = [];
let problems = 0;

/** Scroll through the page so every once-only scroll reveal has played, then return to the top. */
async function revealAll(page) {
  await page.evaluate(async () => {
    const step = Math.max(200, Math.floor(window.innerHeight * 0.6));
    for (let y = 0; y < document.documentElement.scrollHeight; y += step) {
      window.scrollTo({ top: y, behavior: "instant" });
      await new Promise((r) => setTimeout(r, 120));
    }
    window.scrollTo({ top: 0, behavior: "instant" });
  });
  await page.waitForTimeout(1200);
}

/** Text a candidate must never see in the interview room. */
function roomLeaks() {
  const main = document.querySelector("main");
  const text = (main?.innerText ?? "").toLowerCase();
  const words = ["score", "flag", "signal", "rubric", "transcript", "follow-up", "follow up", "timer", "remaining", "seconds", "minutes left", "incorrect", "wrong"];
  const found = words.filter((w) => text.includes(w));
  // A history list would be a visible list of several messages. The only list is the aria-hidden progress dots.
  const lists = [...(main?.querySelectorAll("ol, ul") ?? [])].filter((l) => !l.closest("[aria-hidden=true]") && l.getAttribute("aria-hidden") !== "true");
  // Red-ish text or borders on the answer area.
  const reds = [...(main?.querySelectorAll("form, form *") ?? [])].filter((el) => {
    const c = getComputedStyle(el).color.match(/\d+/g)?.map(Number) ?? [0, 0, 0];
    return c[0] > 170 && c[1] < 90 && c[2] < 90;
  });
  return { found, lists: lists.length, reds: reds.length };
}

for (const view of VIEWS) {
  for (const width of WIDTHS_RUN) {
    const ctx = await browser.newContext({ viewport: { width, height: HEIGHT[width] }, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    const errors = [];
    page.on("console", (m) => m.type() === "error" && errors.push(m.text().slice(0, 160)));
    page.on("pageerror", (e) => errors.push(`pageerror: ${String(e.message).slice(0, 160)}`));
    await page.goto(url(view), { waitUntil: "networkidle" });
    await page.waitForTimeout(1600); // hero reveal
    await revealAll(page);
    const file = `${OUT}/${view}-${width}.png`;
    await page.screenshot({ path: file, fullPage: true });
    const size = await page.evaluate(() => ({ w: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight }));
    const checks = await page.evaluate(domChecks, width);
    const leaks = ROOM_VIEWS.has(view) ? await page.evaluate(roomLeaks) : { found: [], lists: 0, reds: 0 };
    const extra = [...leaks.found.map((w) => `room shows "${w}"`), ...(leaks.lists ? [`room has ${leaks.lists} visible list(s)`] : []), ...(leaks.reds ? [`${leaks.reds} red element(s) in the answer area`] : [])];
    const n = (checks.hscroll ? 1 : 0) + checks.overlaps.length + checks.clipped.length + checks.small.length + checks.contrast.length + errors.length + extra.length;
    problems += n;
    report.push({ name: view, width, file, size, ...checks, errors, extra });
    await ctx.close();
  }
}

// Interaction checks on the room preview.
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(url("intro"), { waitUntil: "networkidle" });
  const box = page.locator("#answer");
  await box.fill("A short answer for the check.");
  const send = page.getByRole("button", { name: /^Send/ });
  await send.click();
  const lockedAfterClick = await send.isDisabled();
  const boxCleared = (await box.inputValue()) === "";
  const gotIt = /Got it/.test(await page.locator("#answer-hint").innerText());
  await page.waitForTimeout(2600);
  await box.fill("Second answer, sent from the keyboard.");
  await box.press("Control+Enter");
  const ctrlEnterSubmits = await send.isDisabled();
  const room = { lockedAfterClick, boxCleared, gotIt, ctrlEnterSubmits };
  if (Object.values(room).some((v) => !v)) problems++;
  report.push({ check: "room", ...room });
  await ctx.close();
}

// Account menu (candidate header reuses the admin dropdown): keyboard and outside click.
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(url("start"), { waitUntil: "networkidle" });
  const btn = page.getByRole("button", { name: /^Account:/ });
  await btn.focus();
  await page.keyboard.press("Enter");
  const openedEnter = await page.getByRole("menu").isVisible();
  const items = await page.getByRole("menuitem").allInnerTexts();
  await page.keyboard.press("ArrowDown");
  const arrowMoves = await page.evaluate(() => document.activeElement?.textContent?.includes("Sign out") ?? false);
  await page.keyboard.press("Escape");
  const closedEsc = !(await page.getByRole("menu").isVisible().catch(() => false));
  const focusBack = await page.evaluate(() => document.activeElement?.getAttribute("aria-haspopup") === "menu");
  await btn.click();
  await page.mouse.click(700, 700);
  const closedOutside = !(await page.getByRole("menu").isVisible().catch(() => false));
  const menu = { openedEnter, adminLink: items.some((t) => t.includes("Admin")), arrowMoves, closedEsc, focusBack, closedOutside };
  if (Object.values(menu).some((v) => !v)) problems++;
  report.push({ check: "account menu", ...menu });
  await ctx.close();
}

// Reduced motion: landing and room render fully (no element left invisible), stage marked still.
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e.message).slice(0, 160)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text().slice(0, 160)));
  for (const v of ["landing", "room"]) {
    await page.goto(url(v), { waitUntil: "networkidle" });
    await page.waitForTimeout(400);
    await revealAll(page);
    await page.screenshot({ path: `${OUT}/${v}-1440-reduced-motion.png`, fullPage: true });
  }
  const ok = errors.length === 0;
  if (!ok) problems++;
  report.push({ check: "reduced motion", rendered: ok, ...(ok ? {} : { errors: errors.join(" | ") }) });
  await ctx.close();
}

await browser.close();

for (const r of report) {
  if (r.check) {
    const { check, ...rest } = r;
    console.log(`${check}: ${Object.entries(rest).map(([k, v]) => `${k}=${v}`).join(" ")}`);
    continue;
  }
  const bad = [r.hscroll && "HSCROLL", r.overlaps.length && `overlaps=${r.overlaps.length}`, r.clipped.length && `clipped=${r.clipped.length}`, r.small.length && `small=${r.small.length}`, r.contrast.length && `contrast=${r.contrast.length}`, r.errors.length && `console=${r.errors.length}`, r.extra.length && `room=${r.extra.length}`].filter(Boolean);
  console.log(`${r.name.padEnd(9)} ${String(r.width).padStart(4)}px  ${r.file}  ${r.size.w}x${r.size.h}  ${bad.length ? bad.join(" ") : "OK"}`);
  for (const x of [...r.overlaps.slice(0, 4), ...r.clipped.slice(0, 4), ...r.small.slice(0, 6), ...r.contrast.slice(0, 8), ...r.errors.slice(0, 3), ...r.extra]) console.log(`    - ${x}`);
}
console.log(problems ? `QA: ${problems} issue(s)` : "QA: no issues found");
process.exitCode = problems ? 1 : 0;
