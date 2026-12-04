// Visual and flow QA for voice mode (phase 8), on the dev-only /dev/candidate-preview route.
//
// 1. Static voice states (sound check, mic states, listening, speaking, thinking, failures) at
//    1440 / 768 / 390 px: the shared DOM checks (horizontal scroll, overlap,
//    clipped text, AA contrast, console errors, 44 px touch targets at 390) + "nothing said is shown".
// 2. The live flow (?view=voice-live: the real voice controller with a fake submit) in Chromium with a
//    fake microphone: --use-fake-device-for-media-stream, --use-fake-ui-for-media-stream and
//    --use-file-for-fake-audio-capture (a WAV built from a generated clip with silence around it).
//    Sound check -> allow mic (level must move) -> test line -> start -> the interviewer speaks ->
//    listening -> the turn ends by itself after the pause (no "I'm done") -> chunks -> the streamed
//    reply is spoken -> listening again -> a second answer ends by itself -> "Type instead".
//    The per-reply timings the page records in development (window.__interviewTimings) are reported.
//
// Usage: npm run qa:voice   (needs `npm run dev`; BASE_URL defaults to http://localhost:3000)
// Optional: PW_EXECUTABLE=<Chromium / headless shell>, MODEL=1 to also wait for the in-browser Kokoro
// model at 1440 (downloads ~86 MB from Hugging Face), FAKE_MIC=<wav> (default .qa/voice/fake-mic.wav),
// SHOTS=1 to also save full-page screenshots (off by default: the checks are DOM/text based).
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { domChecks } from "./qa-checks.mjs";

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const OUT = ".qa/voice";
const WIDTHS = process.env.WIDTHS ? process.env.WIDTHS.split(",").map(Number) : [1440, 768, 390];
const HEIGHT = { 1440: 900, 1024: 768, 768: 1024, 390: 844 };
const STATES = (
  process.env.VIEWS ??
  "soundcheck,soundcheck-ready,soundcheck-denied,voice-speaking,voice-listening,voice-thinking,voice-nosignal,voice-muted,voice-lost,voice-failed,voice-unsupported"
).split(",").filter(Boolean);
const FAKE_MIC = resolve(process.env.FAKE_MIC ?? `${OUT}/fake-mic.wav`);
const url = (v) => `${BASE}/dev/candidate-preview?view=${v}`;
const SHOTS = process.env.SHOTS === "1";
/** Screenshots only when asked for (SHOTS=1). */
const shot = (page, path) => (SHOTS ? page.screenshot({ path, fullPage: true }) : Promise.resolve());

mkdirSync(OUT, { recursive: true });
if (!existsSync(FAKE_MIC)) {
  console.log(`FAIL fake mic file missing: ${FAKE_MIC}`);
  process.exit(1);
}
const browser = await chromium.launch({
  ...(process.env.PW_EXECUTABLE ? { executablePath: process.env.PW_EXECUTABLE } : {}),
  args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--use-file-for-fake-audio-capture=${FAKE_MIC}`],
});
const report = [];
let problems = 0;

/** Nothing the candidate said, and no judgment words, may appear; no red in the answer area. */
function voiceLeaks() {
  const main = document.querySelector("main");
  const text = (main?.innerText ?? "").toLowerCase();
  const words = ["score", "flag", "signal", "rubric", "transcript", "caption", "you said", "timer", "remaining", "seconds", "minutes left", "incorrect", "wrong", "error", "failed"];
  const found = words.filter((w) => text.includes(w));
  const reds = [...(main?.querySelectorAll("[data-voice-dock] *, [data-sound-check] *") ?? [])].filter((el) => {
    const c = getComputedStyle(el).color.match(/\d+/g)?.map(Number) ?? [0, 0, 0];
    return c[0] > 170 && c[1] < 90 && c[2] < 90;
  });
  return { found, reds: reds.length };
}

// ---------- 1. Static states ----------

for (const state of STATES) {
  for (const width of WIDTHS) {
    const ctx = await browser.newContext({ viewport: { width, height: HEIGHT[width] }, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    const errors = [];
    page.on("console", (m) => m.type() === "error" && errors.push(m.text().slice(0, 160)));
    page.on("pageerror", (e) => errors.push(`pageerror: ${String(e.message).slice(0, 160)}`));
    await page.goto(url(state), { waitUntil: "networkidle" });
    await page.waitForTimeout(900);
    const file = SHOTS ? `${OUT}/${state}-${width}.png` : null;
    await shot(page, file);
    const checks = await page.evaluate(domChecks, width);
    const leaks = await page.evaluate(voiceLeaks);
    const extra = [...leaks.found.map((w) => `shows "${w}"`), ...(leaks.reds ? [`${leaks.reds} red element(s)`] : [])];
    const n = (checks.hscroll ? 1 : 0) + checks.overlaps.length + checks.clipped.length + checks.small.length + checks.contrast.length + errors.length + extra.length;
    problems += n;
    report.push({ name: state, width, file, ...checks, errors, extra });
    await ctx.close();
  }
}

// ---------- 2. Live flow with a fake microphone ----------

async function maxBarScale(page, ms) {
  return page.evaluate(async (ms) => {
    let max = 0;
    const end = performance.now() + ms;
    while (performance.now() < end) {
      for (const el of document.querySelectorAll('[aria-label="Microphone level"] > span')) {
        const m = /scaleY\(([\d.]+)\)/.exec(el.style.transform);
        if (m) max = Math.max(max, Number(m[1]));
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    return max;
  }, ms);
}

/** Record the dock's turn states (and answers count) for a while. */
async function watchTurns(page, ms, until) {
  return page.evaluate(
    async ({ ms, until }) => {
      const seen = [];
      const end = performance.now() + ms;
      while (performance.now() < end) {
        const t = document.querySelector("[data-voice-dock]")?.getAttribute("data-turn") ?? "none";
        const stage = document.querySelector('main [data-state]:not([hidden])')?.getAttribute("data-state") ?? "?";
        const key = `${t}/${stage}`;
        if (seen.at(-1) !== key) seen.push(key);
        const answers = Number(document.querySelector("[data-voice-live]")?.getAttribute("data-answers") ?? 0);
        if (until && answers >= until) break;
        await new Promise((r) => setTimeout(r, 80));
      }
      return { seen, answers: Number(document.querySelector("[data-voice-live]")?.getAttribute("data-answers") ?? 0) };
    },
    { ms, until },
  );
}

for (const width of WIDTHS) {
  const ctx = await browser.newContext({ viewport: { width, height: HEIGHT[width] }, deviceScaleFactor: 1, permissions: ["microphone"] });
  const page = await ctx.newPage();
  const errors = [];
  page.on("console", (m) => m.type() === "error" && errors.push(m.text().slice(0, 200)));
  page.on("pageerror", (e) => errors.push(`pageerror: ${String(e.message).slice(0, 200)}`));
  const flow = { width, steps: {} };
  const step = (k, v) => (flow.steps[k] = v);
  try {
    await page.goto(url("voice-live"), { waitUntil: "networkidle" });
    await page.waitForSelector("[data-sound-check]", { timeout: 10_000 });
    step("soundCheckShown", true);
    await page.getByRole("button", { name: "Allow microphone" }).click();
    await page.waitForSelector('[data-sound-check][data-mic="ready"]', { timeout: 10_000 });
    step("micReady", true);
    const scale = await maxBarScale(page, 4000);
    step("meterMoves", scale > 0.3 ? `yes (max scale ${scale.toFixed(2)})` : `NO (max scale ${scale.toFixed(2)})`);
    await shot(page, `${OUT}/live-soundcheck-${width}.png`);

    await page.getByRole("button", { name: /Play a test line/ }).click();
    const played = await page
      .getByRole("button", { name: /Play again/ })
      .waitFor({ timeout: 20_000 })
      .then(() => true)
      .catch(() => false);
    step("testLinePlayed", played);

    if (process.env.MODEL === "1" && width === WIDTHS[0]) {
      const t0 = Date.now();
      const model = await page
        .waitForSelector('[data-sound-check][data-model="ready"], [data-sound-check][data-model="failed"]', { timeout: 240_000 })
        .then((el) => el.getAttribute("data-model"))
        .catch(() => "timeout");
      step("kokoroInBrowser", `${model} after ${Math.round((Date.now() - t0) / 1000)} s`);
    }
    step("noBasicVoiceChoice", (await page.getByRole("button", { name: /basic voice/i }).count()) === 0);
    const startBtn = page.getByRole("button", { name: /Start the interview/ });
    step("startEnabledWithoutWaiting", await startBtn.isEnabled());
    await startBtn.click();
    await page.waitForSelector("[data-voice-dock]", { timeout: 10_000 });

    // First answer: the interviewer speaks (clips), the mic opens, the fake speech ends by itself.
    const first = await watchTurns(page, 45_000, 1);
    step("firstTurnStates", first.seen.join(" > "));
    step("firstAnswerEndsByItself", first.answers >= 1);
    const marks = await page.evaluate(() => ({ ...document.body.dataset }));
    step("chunks", `${marks.chunks ?? 0} uploaded, last ${marks.lastChunkBytes ?? "?"} bytes ${marks.lastChunkType ?? "?"}; parts in answer: ${marks.lastAnswerParts ?? "?"}`);
    step("noImDone", (await page.getByRole("button", { name: /I'm done|Start answering/ }).count()) === 0);

    // The streamed reply is spoken, then it listens again and the next answer also ends by itself.
    const listening = await page
      .waitForSelector('[data-voice-dock][data-turn="listening"]', { timeout: 45_000 })
      .then(() => true)
      .catch(() => false);
    step("listensAfterReply", listening);
    if (listening) {
      await shot(page, `${OUT}/live-listening-${width}.png`);
      const second = await watchTurns(page, 45_000, 2);
      step("secondAnswerEndsByItself", second.answers >= 2);
    }
    const timings = await page.evaluate(() => window.__interviewTimings ?? []);
    step("replyTimings", JSON.stringify(timings));
    const leaks = await page.evaluate(voiceLeaks);
    step("noLeaks", leaks.found.length === 0 && leaks.reds === 0 ? true : JSON.stringify(leaks));

    await page.getByRole("button", { name: "Type instead" }).click();
    const box = await page.waitForSelector("textarea#answer", { timeout: 5000 }).then(() => true).catch(() => false);
    step("typeInstead", box);
    await shot(page, `${OUT}/live-typed-${width}.png`);
  } catch (e) {
    step("exception", String(e.message ?? e).slice(0, 300));
  }
  flow.errors = errors;
  const bad = Object.values(flow.steps).filter((v) => v === false || (typeof v === "string" && /^(NO|timeout)/.test(v))).length + (flow.steps.exception ? 1 : 0) + errors.length;
  problems += bad;
  report.push({ check: "live", ...flow });
  await ctx.close();
}

await browser.close();
writeFileSync(`${OUT}/report.json`, JSON.stringify(report, null, 2));
for (const r of report) {
  if (r.check) {
    console.log(`\n[live ${r.width}]`);
    for (const [k, v] of Object.entries(r.steps)) console.log(`  ${k}: ${v}`);
    if (r.errors.length) console.log(`  console errors: ${r.errors.join(" | ")}`);
    continue;
  }
  const issues = [
    ...(r.hscroll ? ["horizontal scroll"] : []),
    ...r.overlaps.map((x) => `overlap: ${x}`),
    ...r.clipped.map((x) => `clipped: ${x}`),
    ...r.small.map((x) => `small target: ${x}`),
    ...r.contrast.map((x) => `contrast: ${x}`),
    ...r.errors.map((x) => `console: ${x}`),
    ...r.extra,
  ];
  console.log(`${issues.length ? "ISSUES" : "ok    "} ${r.name} @${r.width}${issues.length ? `\n    ${issues.slice(0, 8).join("\n    ")}` : ""}`);
}
console.log(`\n${problems ? `${problems} problem(s)` : "0 problems"}${SHOTS ? `; screenshots in ${OUT}/` : ""}; report in ${OUT}/report.json`);
process.exit(problems ? 1 : 0);
