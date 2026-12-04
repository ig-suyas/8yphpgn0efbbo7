// Landing QA (phase 10A): the glass intro and the new landing, in a real browser.
// - Shatter by click, touch (hasTouch), wheel, key and the 10 s auto-trigger: the overlay breaks, is
//   removed from the DOM, the page scrolls afterwards, no console errors, CLS near 0.
// - Reduced motion (300 ms fade, static chapters), no JavaScript (real site shown, no lock), 390 px.
// - Screenshot frames at t = 0, 200, 600, 1200 ms after the trigger (desktop click, phone tap), for review.
// - Layout at 1440, 768 and 390: no horizontal overflow; in every chapter of the pinned story the text
//   and the picture sit inside the stage and do not overlap; static layout DOM checks (shared).
// - Header: the Product dropdown and the phone menu work from the keyboard.
//
// Usage: npm run qa:landing  (needs the app running; BASE_URL defaults to http://localhost:3000)
// Optional: PW_EXECUTABLE=<Chromium or headless shell>, SKIP_AUTO=1 (skip the 10 s auto-trigger run).
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";
import { domChecks } from "./qa-checks.mjs";

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const OUT = ".qa/landing";
mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch(process.env.PW_EXECUTABLE ? { executablePath: process.env.PW_EXECUTABLE } : {});
let failures = 0;
const frames = [];
const ok = (cond, name, detail = "") => {
  if (!cond) failures++;
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
};

const DESKTOP = { viewport: { width: 1440, height: 900 } };
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 };

async function open(options = {}, path = "/") {
  const context = await browser.newContext({ deviceScaleFactor: 1, ...options });
  await context.route("**/api/visit", (r) => r.fulfill({ status: 204 }));
  await context.addInitScript(() => {
    window.__cls = 0;
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) if (!e.hadRecentInput) window.__cls += e.value;
      }).observe({ type: "layout-shift", buffered: true });
    } catch {}
  });
  const page = await context.newPage();
  const errors = [];
  page.on("console", (m) => m.type() === "error" && errors.push(m.text().slice(0, 200)));
  page.on("pageerror", (e) => errors.push(`${e.name}: ${e.message.slice(0, 160)}`));
  await page.goto(BASE + path, { waitUntil: "load" });
  return { context, page, errors };
}

const ready = (page) => page.waitForSelector("#wf-intro[data-ready='1']", { timeout: 15000 });
const phase = (page) => page.evaluate(() => document.getElementById("wf-intro")?.dataset.phase ?? "removed");
const shardCount = (page) => page.evaluate(() => document.querySelectorAll("#wf-intro div[style*='clip-path']").length);
const gone = (page, ms = 2500) => page.waitForFunction(() => !document.getElementById("wf-intro"), null, { timeout: ms }).then(() => true, () => false);

/** Trigger, then watch: time to removal, shard count at its peak, whether the page scrolls afterwards. */
async function shatterRun(name, options, trigger, expectShards) {
  const { context, page, errors } = await open(options);
  await ready(page);
  const lockedBefore = await page.evaluate(() => getComputedStyle(document.documentElement).overflow === "hidden");
  const t0 = Date.now();
  await trigger(page);
  let peak = 0;
  for (let i = 0; i < 10; i++) {
    peak = Math.max(peak, await shardCount(page));
    await page.waitForTimeout(60);
  }
  const removed = await gone(page);
  const ms = Date.now() - t0;
  await page.waitForTimeout(400);
  const after = await page.evaluate(async () => {
    const h1 = document.querySelector("h1");
    const reveal = h1?.closest("[data-reveal]");
    window.scrollTo({ top: 700, behavior: "instant" });
    await new Promise((r) => setTimeout(r, 120));
    return {
      unlocked: getComputedStyle(document.documentElement).overflow !== "hidden" && getComputedStyle(document.body).overflow !== "hidden",
      scrolled: Math.round(window.scrollY),
      heroOpacity: reveal ? Number(getComputedStyle(reveal).opacity) : -1,
      cls: window.__cls,
    };
  });
  // A real wheel turn must scroll too (not only scrollTo).
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  await page.mouse.move(200, 400);
  if (!options.isMobile) await page.mouse.wheel(0, 500);
  await page.waitForTimeout(700);
  const wheelY = await page.evaluate(() => Math.round(window.scrollY));

  ok(lockedBefore, `${name}: page scroll locked while the glass is up`);
  ok(expectShards === 0 ? peak === 0 : Math.abs(peak - expectShards) <= 2, `${name}: shards`, `${peak}`);
  ok(removed, `${name}: overlay removed from the DOM`, `${ms} ms after the trigger`);
  ok(after.unlocked && after.scrolled > 600, `${name}: page scrolls afterwards`, `scrollY ${after.scrolled}`);
  if (!options.isMobile) ok(wheelY > 100, `${name}: mouse wheel scrolls afterwards`, `scrollY ${wheelY}`);
  ok(after.heroOpacity > 0.95, `${name}: hero revealed`, `opacity ${after.heroOpacity}`);
  ok(after.cls < 0.02, `${name}: CLS near 0`, after.cls.toFixed(4));
  ok(errors.length === 0, `${name}: no console errors`, errors.join(" | "));
  await context.close();
  return ms;
}

/** Screenshot frames at fixed times after the trigger (a fresh page per frame, so timing stays honest). */
async function captureFrames(label, options, trigger) {
  for (const t of [0, 200, 600, 1200]) {
    const { context, page } = await open(options);
    await ready(page);
    await page.evaluate(() => (window.__t0 = performance.now()));
    await trigger(page);
    if (t) await page.waitForTimeout(t);
    const at = await page.evaluate(() => Math.round(performance.now() - window.__t0));
    const file = `${OUT}/shatter-${label}-t${String(t).padStart(4, "0")}.png`;
    await page.screenshot({ path: file });
    frames.push(`${file} (captured ~${at} ms after the trigger)`);
    await context.close();
  }
}

const click = (page) => page.mouse.click(520, 360);
const tap = (page) => page.touchscreen.tap(140, 300);

// 1. The triggers.
const clickMs = await shatterRun("click 1440", DESKTOP, click, 48);
await shatterRun("touch 390 (hasTouch)", PHONE, tap, 28);
await shatterRun("touchmove 390", PHONE, async (page) => {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 200, y: 600 }] });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 200, y: 450 }] });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}, 28);
await shatterRun("wheel 1440", DESKTOP, (page) => page.mouse.move(700, 450).then(() => page.mouse.wheel(0, 300)), 48);
await shatterRun("key ArrowDown 1440", DESKTOP, (page) => page.keyboard.press("ArrowDown"), 48);
await shatterRun("key Enter 768", { viewport: { width: 768, height: 1024 } }, (page) => page.keyboard.press("Enter"), 48);
await shatterRun("key Space 1440", DESKTOP, (page) => page.keyboard.press(" "), 48);
await shatterRun("reduced motion (300 ms fade)", { ...DESKTOP, reducedMotion: "reduce" }, click, 0);
if (!process.env.SKIP_AUTO) {
  const { context, page, errors } = await open(DESKTOP);
  await ready(page);
  await page.waitForTimeout(9000);
  const before = await phase(page);
  const removed = await gone(page, 4500);
  ok(before === "idle" && removed, "auto-trigger after 10 s", `idle at 9 s: ${before === "idle"}`);
  ok(errors.length === 0, "auto-trigger: no console errors", errors.join(" | "));
  await context.close();
}

// 2. Frames.
await captureFrames("click-1440", DESKTOP, click);
await captureFrames("tap-390", PHONE, tap);

// 3. Tab never gets trapped behind the glass: it breaks it and focus lands on a real control.
{
  const { context, page } = await open(DESKTOP);
  await ready(page);
  await page.keyboard.press("Tab");
  const removed = await gone(page);
  const stops = [];
  for (let i = 0; i < 5; i++) {
    stops.push(await page.evaluate(() => document.activeElement?.textContent?.trim().slice(0, 30) ?? ""));
    await page.keyboard.press("Tab");
  }
  ok(removed && stops.filter(Boolean).length >= 4, "Tab breaks the glass and keeps moving through the page", stops.join(" > "));
  await context.close();
}

// 4. No JavaScript: the real site, no glass, no lock, every chapter visible.
{
  const context = await browser.newContext({ ...DESKTOP, javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto(BASE + "/");
  const r = await page.evaluate(() => {
    const intro = document.getElementById("wf-intro");
    const chapters = [...document.querySelectorAll("[data-chapter] [data-drive]")].map((e) => Number(getComputedStyle(e).opacity));
    return {
      introHidden: !intro || getComputedStyle(intro).display === "none",
      unlocked: getComputedStyle(document.documentElement).overflow !== "hidden",
      h1: Number(getComputedStyle(document.querySelector("h1").closest("[data-reveal]")).opacity),
      chapters,
      tall: document.documentElement.scrollHeight > innerHeight * 3,
    };
  });
  ok(r.introHidden && r.unlocked && r.h1 === 1, "no-JS: glass hidden, page unlocked, hero visible");
  ok(r.chapters.length >= 8 && r.chapters.every((o) => o === 1), "no-JS: all four chapters visible (static)", r.chapters.join(","));
  await page.mouse.wheel(0, 800);
  await page.waitForTimeout(300);
  ok((await page.evaluate(() => scrollY)) > 100, "no-JS: page scrolls");
  await context.close();
}

// 5. Layout per width: pinned chapters fit, no horizontal overflow; static layout passes the shared checks.
for (const [width, height] of [
  [1440, 900],
  [1366, 768],
  [768, 1024],
  [390, 844],
]) {
  const { context, page, errors } = await open({ viewport: { width, height } });
  await ready(page);
  await page.mouse.click(10, height - 10);
  await gone(page);
  await page.waitForTimeout(1200);
  const fold = await page.evaluate(() => {
    const hero = document.querySelector("#hero-title").closest("section");
    const buttons = [...hero.querySelectorAll("a")].map((a) => a.getBoundingClientRect().bottom);
    return { buttons: buttons.length, lowest: Math.round(Math.max(...buttons)), vh: innerHeight };
  });
  ok(fold.buttons === 2 && fold.lowest <= fold.vh, `${width}x${height}: hero heading and both buttons above the fold`, `${fold.lowest} <= ${fold.vh}`);
  const res = await page.evaluate(async () => {
    const out = { hscroll: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1, chapters: [] };
    const how = document.getElementById("how");
    const stage = how.querySelector("[data-pin-stage]");
    const span = how.offsetHeight - innerHeight;
    const title = how.querySelector("#how-title").parentElement.getBoundingClientRect();
    for (let i = 0; i < 4; i++) {
      window.scrollTo({ top: how.offsetTop + ((i + 0.5) / 4) * span, behavior: "instant" });
      await new Promise((r) => setTimeout(r, 700));
      const s = stage.getBoundingClientRect();
      const art = how.querySelectorAll("[data-chapter]")[i];
      const [text, vis] = art.querySelectorAll(":scope > div > [data-drive]");
      const t = text.getBoundingClientRect();
      const box = vis.querySelector(".wf-box").getBoundingClientRect();
      const inside = (r) => r.top >= s.top - 1 && r.bottom <= s.bottom + 1 && r.left >= s.left - 1 && r.right <= s.right + 1;
      const hit = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 2 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 2;
      const titleNow = how.querySelector("#how-title").parentElement.getBoundingClientRect();
      // Every picture element must stay inside the picture box.
      const spill = [...vis.querySelectorAll(".wf-box *")].filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width && (r.right > box.right + 2 || r.left < box.left - 2 || r.bottom > box.bottom + 2 || r.top < box.top - 2);
      }).length;
      out.chapters.push({
        i,
        opacity: Number(getComputedStyle(text).opacity),
        textInside: inside(t),
        boxInside: inside(box),
        overlap: hit(t, box),
        titleOverlap: hit(titleNow, t),
        spill,
      });
    }
    void title;
    window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" });
    await new Promise((r) => setTimeout(r, 300));
    out.hscroll ||= document.documentElement.scrollWidth > document.documentElement.clientWidth + 1;
    return out;
  });
  ok(!res.hscroll, `${width}: no horizontal overflow`);
  for (const c of res.chapters) {
    ok(c.opacity > 0.95 && c.textInside && c.boxInside && !c.overlap && !c.titleOverlap && c.spill === 0, `${width}: chapter ${c.i + 1} fits the stage`, JSON.stringify(c));
  }
  ok(errors.length === 0, `${width}: no console errors`, errors.join(" | "));
  await context.close();

  // Static layout (reduced motion): the shared DOM checks.
  const s = await open({ viewport: { width, height }, reducedMotion: "reduce" });
  await ready(s.page);
  await s.page.keyboard.press("Tab");
  await gone(s.page);
  await s.page.evaluate(() => (document.activeElement)?.blur());
  const dom = await s.page.evaluate(domChecks, width);
  ok(!dom.hscroll && dom.overlaps.length === 0 && dom.clipped.length === 0, `${width}: static layout has no overlap or clipping`, [...dom.overlaps, ...dom.clipped].slice(0, 4).join(" | "));
  ok(dom.contrast.length === 0, `${width}: text contrast AA`, dom.contrast.slice(0, 4).join(" | "));
  if (width === 390) ok(dom.small.length === 0, "390: touch targets >= 44 px", dom.small.slice(0, 4).join(" | "));
  await s.context.close();
}

// 6. Header: dropdown (desktop) and the full-screen menu (phone), keyboard only.
{
  const { context, page } = await open(DESKTOP);
  await ready(page);
  await page.keyboard.press("Tab"); // breaks the glass, focus on the skip link
  await gone(page);
  const product = page.getByRole("button", { name: "Product" });
  await product.focus();
  await page.keyboard.press("ArrowDown");
  await page.waitForTimeout(100);
  const opened = await page.evaluate(() => ({
    expanded: document.querySelector("button[aria-controls]")?.getAttribute("aria-expanded"),
    focus: document.activeElement?.textContent?.trim(),
  }));
  await page.keyboard.press("ArrowDown");
  const second = await page.evaluate(() => document.activeElement?.textContent?.trim());
  await page.keyboard.press("Escape");
  const closed = await page.evaluate(() => ({
    expanded: document.querySelector("button[aria-controls]")?.getAttribute("aria-expanded"),
    focus: document.activeElement?.textContent?.trim(),
  }));
  ok(opened.expanded === "true" && /The interview/.test(opened.focus ?? "") && /The report/.test(second ?? ""), "Product dropdown opens with ArrowDown, arrows move", `${opened.focus} > ${second}`);
  ok(closed.expanded === "false" && closed.focus === "Product", "Escape closes the dropdown and returns focus");
  await context.close();

  const m = await open(PHONE);
  await ready(m.page);
  await m.page.touchscreen.tap(20, 820);
  await gone(m.page);
  await m.page.getByRole("button", { name: "Menu" }).click();
  const menu = await m.page.evaluate(() => {
    const d = document.querySelector("dialog[aria-label='Site menu']");
    const r = d?.getBoundingClientRect();
    return { open: Boolean(d?.open), full: Boolean(r && r.width >= innerWidth - 1 && r.height >= innerHeight - 1), focusIn: Boolean(d?.contains(document.activeElement)) };
  });
  await m.page.keyboard.press("Escape");
  const after = await m.page.evaluate(() => ({ open: Boolean(document.querySelector("dialog[aria-label='Site menu']")?.open), focus: document.activeElement?.textContent?.trim() }));
  ok(menu.open && menu.full && menu.focusIn, "phone menu opens full-screen with focus inside");
  ok(!after.open && after.focus === "Menu", "Escape closes the phone menu and returns focus");
  await m.context.close();
}

await browser.close();
console.log(`\nclick-to-removed: ${clickMs} ms`);
console.log(`frames (review them):\n  ${frames.join("\n  ")}`);
console.log(failures ? `\n${failures} failure(s)` : "\nall landing checks passed");
process.exit(failures ? 1 : 0);
