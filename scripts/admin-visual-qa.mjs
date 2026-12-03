// Visual QA for the admin UI using the dev-only /dev/admin-preview route (fixture data, no auth bypass).
// Takes full-page screenshots at 1440 / 1024 / 768 / 390 px and checks, from the DOM:
// horizontal scroll, overlapping text, clipped text, text contrast (AA), console errors, small touch targets (390 px),
// and the account menu keyboard behaviour.
//
// Usage: npm run qa:admin   (needs `npm run dev` running; BASE_URL defaults to http://localhost:3000)
// Optional: PW_EXECUTABLE=<path to a Chromium/headless shell> when Playwright's own build is not installed.
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";
import { domChecks } from "./qa-checks.mjs";

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const OUT = ".qa/admin";
const WIDTHS = [1440, 1024, 768, 390];
const PAGES = {
  overview: "/dev/admin-preview?view=overview",
  candidates: "/dev/admin-preview?view=candidates",
  detail: "/dev/admin-preview?view=detail",
  states: "/dev/admin-preview?view=states",
};

mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch(process.env.PW_EXECUTABLE ? { executablePath: process.env.PW_EXECUTABLE } : {});
const report = [];
let problems = 0;

for (const [name, path] of Object.entries(PAGES)) {
  for (const width of WIDTHS) {
    const ctx = await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    const errors = [];
    page.on("console", (m) => m.type() === "error" && errors.push(m.text().slice(0, 160)));
    page.on("pageerror", (e) => errors.push(`pageerror: ${String(e.message).slice(0, 160)}`));
    await page.goto(`${BASE}${path}`, { waitUntil: "networkidle" });
    await page.waitForTimeout(1800); // let the one-time reveal / count-up / stagger finish
    const file = `${OUT}/${name}-${width}.png`;
    await page.screenshot({ path: file, fullPage: true });
    const size = await page.evaluate(() => ({ w: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight }));
    const checks = await page.evaluate(domChecks, width);
    const n = (checks.hscroll ? 1 : 0) + checks.overlaps.length + checks.clipped.length + checks.small.length + checks.contrast.length + errors.length;
    problems += n;
    report.push({ name, width, file, size, ...checks, errors });
    await ctx.close();
  }
}

// Account menu: keyboard and outside click.
{
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(`${BASE}${PAGES.overview}`, { waitUntil: "networkidle" });
  const btn = page.getByRole("button", { name: /^Account:/ });
  await btn.focus();
  await page.keyboard.press("Enter");
  const openedEnter = await page.getByRole("menu").isVisible();
  const focusInMenu = await page.evaluate(() => document.activeElement?.getAttribute("role") === "menuitem");
  const text = await page.getByRole("menu").innerText();
  await page.keyboard.press("Escape");
  const closedEsc = !(await page.getByRole("menu").isVisible().catch(() => false));
  const focusBack = await page.evaluate(() => document.activeElement?.getAttribute("aria-haspopup") === "menu");
  await page.keyboard.press("ArrowDown");
  const openedArrow = await page.getByRole("menu").isVisible();
  await page.mouse.click(700, 600);
  const closedOutside = !(await page.getByRole("menu").isVisible().catch(() => false));
  const menu = { openedEnter, focusInMenu, signedInAs: /Signed in as/.test(text) && /@example\.test/.test(text), closedEsc, focusBack, openedArrow, closedOutside };
  if (Object.values(menu).some((v) => !v)) problems++;
  report.push({ menu });
  await ctx.close();
}

await browser.close();

for (const r of report) {
  if (r.menu) {
    console.log(`account menu: ${Object.entries(r.menu).map(([k, v]) => `${k}=${v}`).join(" ")}`);
    continue;
  }
  const bad = [r.hscroll && "HSCROLL", r.overlaps.length && `overlaps=${r.overlaps.length}`, r.clipped.length && `clipped=${r.clipped.length}`, r.small.length && `small=${r.small.length}`, r.contrast.length && `contrast=${r.contrast.length}`, r.errors.length && `console=${r.errors.length}`].filter(Boolean);
  console.log(`${r.name.padEnd(10)} ${String(r.width).padStart(4)}px  ${r.file}  ${r.size.w}x${r.size.h}  ${bad.length ? bad.join(" ") : "OK"}`);
  for (const x of [...r.overlaps.slice(0, 4), ...r.clipped.slice(0, 4), ...r.small.slice(0, 6), ...r.contrast.slice(0, 8), ...r.errors.slice(0, 3)]) console.log(`    - ${x}`);
}
console.log(problems ? `QA: ${problems} issue(s)` : "QA: no issues found");
process.exitCode = problems ? 1 : 0;
