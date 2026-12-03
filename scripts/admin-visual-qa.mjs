// Visual QA for the admin UI using the dev-only /dev/admin-preview route (fixture data, no auth bypass).
// Takes full-page screenshots at 1440 / 1024 / 768 / 390 px and checks, from the DOM:
// horizontal scroll, overlapping text, clipped text, text contrast (AA), console errors, small touch targets (390 px),
// and the account menu keyboard behaviour.
//
// Usage: npm run qa:admin   (needs `npm run dev` running; BASE_URL defaults to http://localhost:3000)
// Optional: PW_EXECUTABLE=<path to a Chromium/headless shell> when Playwright's own build is not installed.
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";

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

function domChecks(width) {
  const out = { hscroll: false, overlaps: [], clipped: [], small: [], contrast: [] };
  const doc = document.documentElement;
  out.hscroll = doc.scrollWidth > doc.clientWidth + 1;
  // Content of a closed <details> (other than its summary) is not rendered.
  const inClosedDetails = (el) => {
    const d = el.closest("details:not([open])");
    return Boolean(d && !el.closest("summary"));
  };
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none" && !el.closest(".sr-only, dialog:not([open])") && !inClosedDetails(el);
  };
  const label = (el) => `${el.tagName.toLowerCase()}${el.className && typeof el.className === "string" ? "." + el.className.split(" ").slice(0, 2).join(".") : ""} "${(el.textContent ?? "").trim().slice(0, 40)}"`;

  // Leaf text elements: overlap between unrelated elements.
  const leaves = [...document.querySelectorAll("main *, header *")].filter(
    (el) => visible(el) && el.children.length === 0 && (el.textContent ?? "").trim().length > 0,
  );
  // Inline elements that wrap have one box per line; compare those boxes, not the bounding box.
  const boxes = leaves.map((el) => [...el.getClientRects()]);
  const hit = (a, b) =>
    Math.min(a.right, b.right) - Math.max(a.left, b.left) > 2 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 2;
  for (let i = 0; i < leaves.length; i++) {
    for (let j = i + 1; j < leaves.length; j++) {
      if (leaves[i].contains(leaves[j]) || leaves[j].contains(leaves[i])) continue;
      if (boxes[i].some((a) => boxes[j].some((b) => hit(a, b)))) out.overlaps.push(`${label(leaves[i])} x ${label(leaves[j])}`);
    }
  }
  // Clipped text that is not an intentional ellipsis.
  for (const el of document.querySelectorAll("main *, header *")) {
    if (!visible(el) || !(el.textContent ?? "").trim()) continue;
    const s = getComputedStyle(el);
    const hidden = s.overflowX === "hidden" || s.overflow === "hidden" || s.overflowX === "clip";
    if (hidden && el.scrollWidth > el.clientWidth + 1 && s.textOverflow !== "ellipsis" && !el.closest("svg")) out.clipped.push(label(el));
  }
  // Text contrast (WCAG AA): resolve any CSS color through a canvas, composite backgrounds up the tree.
  const ctx2d = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true });
  const rgba = (css) => {
    ctx2d.clearRect(0, 0, 1, 1);
    ctx2d.fillStyle = "#000";
    ctx2d.fillStyle = css;
    ctx2d.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = ctx2d.getImageData(0, 0, 1, 1).data;
    return [r, g, b, a / 255];
  };
  const over = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1);
  const lum = ([r, g, b]) =>
    [r, g, b].map((v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((acc, v, i) => acc + v * [0.2126, 0.7152, 0.0722][i], 0);
  const background = (el) => {
    const layers = [];
    for (let n = el; n; n = n.parentElement) {
      const c = rgba(getComputedStyle(n).backgroundColor);
      if (c[3] > 0) layers.push(c);
      if (c[3] >= 1) break;
    }
    return layers.reduceRight((under, top) => over(top, under), [255, 255, 255, 1]);
  };
  for (const el of leaves) {
    if (el.closest("svg, [aria-hidden=true]")) continue;
    const s = getComputedStyle(el);
    const bg = background(el);
    const fg = over(rgba(s.color), bg);
    const [l1, l2] = [lum(fg), lum(bg)].sort((x, y) => y - x);
    const ratio = (l1 + 0.05) / (l2 + 0.05);
    const px = parseFloat(s.fontSize);
    const large = px >= 24 || (px >= 18.66 && Number(s.fontWeight) >= 700);
    if (ratio < (large ? 3 : 4.5)) out.contrast.push(`${label(el)} ${ratio.toFixed(2)}:1`);
  }
  // Touch targets on mobile.
  if (width <= 390) {
    for (const el of document.querySelectorAll("main a, main button, main select, main input, main summary, header a, header button")) {
      if (!visible(el) || el.closest("p, li > p")) continue; // inline text links are exempt (WCAG 2.5.8)
      // A small control inside a label counts the label as its target.
      const r = (el.matches("input") && el.closest("label")) ? el.closest("label").getBoundingClientRect() : el.getBoundingClientRect();
      if (r.height < 43.5) out.small.push(`${label(el)} ${Math.round(r.width)}x${Math.round(r.height)}`);
    }
  }
  return out;
}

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
