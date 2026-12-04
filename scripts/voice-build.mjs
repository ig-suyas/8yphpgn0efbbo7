// Pre-generates the interviewer's voice (Kokoro, voice af_heart) for every fixed sentence: the
// interview messages (src/server/interview/messages.ts), the extra voice lines
// (src/lib/voice/phrases.ts) and every bank question (src/ai-screening/data/*.json), split into
// sentences exactly like the browser splits them (src/lib/voice/text.ts).
//
// Output: public/voice/<key>.mp3 + public/voice/manifest.json, keyed by the sha256 of the normalized
// sentence. Idempotent: existing clips are kept, missing ones generated, unused ones removed; a change
// of voice, speed, model or format regenerates everything.
//
// Weights: downloaded from the official Hugging Face repo (onnx-community/Kokoro-82M-v1.0-ONNX,
// Apache-2.0) into .cache/kokoro (gitignored). They are never committed; only the clips are.
//
// Every clip is generated from the cleaned speech text (src/lib/voice/speech-text.ts: numbers, symbols,
// pronunciations), then trimmed, loudness-normalized (BS.1770, -16 LUFS, peak below -1 dBFS) and faded
// (8 ms) with src/lib/voice/loudness.ts, the same code the browser uses on runtime speech.
//
// Encoding: ffmpeg (mp3, mono, 24 kHz, 48 kbps) when it is on PATH, otherwise the optional JS encoder
// @breezystack/lamejs (install it with `npm i -D @breezystack/lamejs` if you have no ffmpeg).
//
// Usage: npm run voice:build            (generate)
//        npm run voice:build -- --dry   (list counts only, no model download)
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { VOICE_CONFIG } from "../src/lib/voice/config.ts";
import { processSpeech, integratedLoudness, peak, TARGET_LUFS, PEAK_DBFS, FADE_MS } from "../src/lib/voice/loudness.ts";
import { VOICE_PHRASES } from "../src/lib/voice/phrases.ts";
import { SPEECH_TEXT_VERSION, speechText } from "../src/lib/voice/speech-text.ts";
import { clipKey, splitSentences } from "../src/lib/voice/text.ts";
import * as messages from "../src/server/interview/messages.ts";

/** Windows may hold a just-replaced file briefly (indexer, antivirus): retry the write a few times. */
function writeRetrying(path, data) {
  for (let i = 0; ; i++) {
    try {
      writeFileSync(path, data);
      return;
    } catch (e) {
      if (i >= 6) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150 * (i + 1));
    }
  }
}

const DRY = process.argv.includes("--dry");
const OUT = join(process.cwd(), "public", "voice");
const MANIFEST = join(OUT, "manifest.json");
const CACHE = join(process.cwd(), ".cache", "kokoro");
const BUILD_DTYPE = "fp32"; // best quality for the committed clips (the browser uses q8 on WASM)
const FORMAT = "mp3-24k-48kbps-mono";
const SAMPLE_RATE = 24_000;

// ---------- 1. Collect the sentences ----------

function fixedMessages() {
  const m = messages;
  return [
    m.INTRO_TEXT,
    m.INTRO_FOLLOWUP_TEXT,
    m.CORE_START_BRIDGE,
    ...m.BRIDGES,
    ...m.WRAP_UP_BRIDGES,
    m.CANDIDATE_QUESTIONS_TEXT,
    m.ANYTHING_ELSE_TEXT,
    m.HIRING_TEAM_TEXT,
    m.CLOSING_TEXT,
    m.ENDED_TEXT,
    m.MOMENT_TEXT,
    ...m.DIDNT_CATCH,
    ...m.REPHRASE_OPENERS,
    m.CLARIFY_FALLBACK_TEXT,
    m.BOUNDARY_TEXT,
    m.BOUNDARY_END_TEXT,
    m.PAUSE_END_TEXT,
    m.typedEmptyMessage(""),
  ];
}

function bankQuestions() {
  const dir = join(process.cwd(), "src", "ai-screening", "data");
  const out = [];
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".json")).sort()) {
    const bank = JSON.parse(readFileSync(join(dir, f), "utf8"));
    for (const q of bank.questions ?? []) {
      if (q.text.includes("{{")) continue; // resume templates are filled per candidate
      out.push(q.text);
    }
  }
  return out;
}

const groups = { messages: fixedMessages(), phrases: VOICE_PHRASES, bank: bankQuestions() };
const wanted = new Map(); // key -> sentence
const perGroup = {};
for (const [name, texts] of Object.entries(groups)) {
  let n = 0;
  for (const t of texts) {
    for (const s of splitSentences(t)) {
      const key = await clipKey(s);
      if (!wanted.has(key)) {
        wanted.set(key, s);
        n += 1;
      }
    }
  }
  perGroup[name] = n;
}

// ---------- 2. Compare with the existing manifest ----------

const header = {
  version: 1,
  // Changing any of these regenerates every clip.
  speechText: SPEECH_TEXT_VERSION,
  processing: `lufs${TARGET_LUFS}-peak${PEAK_DBFS}-fade${FADE_MS}-trim-limit-v2`,
  voice: VOICE_CONFIG.voice,
  speed: VOICE_CONFIG.speed,
  model: VOICE_CONFIG.model.repo,
  dtype: BUILD_DTYPE,
  format: FORMAT,
};
let old = null;
if (existsSync(MANIFEST)) {
  try {
    old = JSON.parse(readFileSync(MANIFEST, "utf8"));
  } catch {
    old = null;
  }
}
const sameHeader = old && Object.entries(header).every(([k, v]) => old[k] === v);
const clips = {};
const todo = [];
for (const [key, sentence] of wanted) {
  const prev = sameHeader ? old.clips?.[key] : null;
  if (prev && existsSync(join(OUT, prev.file))) clips[key] = prev;
  else todo.push([key, sentence]);
}

console.log(`sentences: ${wanted.size} (messages ${perGroup.messages}, voice lines ${perGroup.phrases}, bank ${perGroup.bank})`);
console.log(`existing clips kept: ${Object.keys(clips).length}, to generate: ${todo.length}${sameHeader || !old ? "" : " (voice settings changed: regenerating all)"}`);
if (DRY) process.exit(0);

// ---------- 3. Encoder ----------

const hasFfmpeg = spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status === 0;
let lame = null;
if (!hasFfmpeg && todo.length) {
  try {
    lame = await import("@breezystack/lamejs");
  } catch {
    console.log("FAIL no encoder: install ffmpeg (on PATH) or run `npm i -D @breezystack/lamejs`");
    process.exit(1);
  }
}

function toInt16(samples) {
  const pcm = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) pcm[i] = Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32767)));
  return pcm;
}

function encodeMp3(samples) {
  const pcm = toInt16(samples);
  if (hasFfmpeg) {
    const r = spawnSync(
      "ffmpeg",
      ["-hide_banner", "-loglevel", "error", "-f", "s16le", "-ar", String(SAMPLE_RATE), "-ac", "1", "-i", "pipe:0", "-codec:a", "libmp3lame", "-b:a", "48k", "-f", "mp3", "pipe:1"],
      { input: Buffer.from(pcm.buffer), maxBuffer: 64 * 1024 * 1024 },
    );
    if (r.status !== 0) throw new Error("ffmpeg failed");
    return r.stdout;
  }
  const enc = new lame.Mp3Encoder(1, SAMPLE_RATE, 48);
  const parts = [];
  for (let i = 0; i < pcm.length; i += 1152) parts.push(Buffer.from(enc.encodeBuffer(pcm.subarray(i, i + 1152))));
  parts.push(Buffer.from(enc.flush()));
  return Buffer.concat(parts);
}


// ---------- 4. Generate ----------

mkdirSync(OUT, { recursive: true });
const loudness = [];
const peaks = [];
if (todo.length) {
  const { env } = await import("@huggingface/transformers");
  env.cacheDir = CACHE;
  const { KokoroTTS } = await import("kokoro-js");
  const t0 = Date.now();
  let tts;
  try {
    tts = await KokoroTTS.from_pretrained(VOICE_CONFIG.model.repo, { dtype: BUILD_DTYPE, device: "cpu" });
  } catch (e) {
    console.log(`FAIL model: could not download or load ${VOICE_CONFIG.model.repo} (${e?.name ?? "error"}: ${String(e?.message ?? e).slice(0, 200)})`);
    process.exit(1);
  }
  console.log(`model ready in ${((Date.now() - t0) / 1000).toFixed(1)} s (${VOICE_CONFIG.model.repo}, ${BUILD_DTYPE}, cpu)`);
  let done = 0;
  for (const [key, sentence] of todo) {
    const audio = await tts.generate(speechText(sentence), { voice: VOICE_CONFIG.voice, speed: VOICE_CONFIG.speed });
    if (audio.sampling_rate !== SAMPLE_RATE) throw new Error(`unexpected sample rate ${audio.sampling_rate}`);
    const samples = processSpeech(audio.audio, SAMPLE_RATE);
    const l = integratedLoudness(samples, SAMPLE_RATE);
    loudness.push(l);
    peaks.push(20 * Math.log10(peak(samples)));
    const file = `${key.slice(0, 16)}.mp3`;
    writeRetrying(join(OUT, file), encodeMp3(samples));
    clips[key] = { file, ms: Math.round((samples.length / SAMPLE_RATE) * 1000) };
    done += 1;
    if (done % 20 === 0 || done === todo.length) console.log(`  ${done}/${todo.length}`);
  }
}

// ---------- 5. Manifest, cleanup, report ----------

const sorted = Object.fromEntries(Object.entries(clips).sort(([a], [b]) => a.localeCompare(b)));
writeFileSync(MANIFEST, `${JSON.stringify({ ...header, clips: sorted }, null, 1)}\n`);
const used = new Set(Object.values(sorted).map((c) => c.file));
let removed = 0;
for (const f of readdirSync(OUT)) {
  if (f === "manifest.json" || used.has(f)) continue;
  rmSync(join(OUT, f));
  removed += 1;
}
const bytes = [...used].reduce((n, f) => n + statSync(join(OUT, f)).size, 0) + statSync(MANIFEST).size;
const seconds = Object.values(sorted).reduce((n, c) => n + c.ms, 0) / 1000;
console.log(`removed unused: ${removed}`);
if (loudness.length) {
  const finite = loudness.filter(Number.isFinite).sort((a, b) => a - b);
  const q = (p) => finite[Math.min(finite.length - 1, Math.floor(p * finite.length))];
  console.log(`loudness of new clips: min ${q(0).toFixed(1)} median ${q(0.5).toFixed(1)} max ${q(1).toFixed(1)} LUFS; highest peak ${Math.max(...peaks).toFixed(2)} dBFS`);
}
console.log(`OK clips=${used.size} audio=${(seconds / 60).toFixed(1)} min total=${(bytes / 1024 / 1024).toFixed(2)} MB (incl. manifest) encoder=${hasFfmpeg ? "ffmpeg" : "lamejs"}`);
