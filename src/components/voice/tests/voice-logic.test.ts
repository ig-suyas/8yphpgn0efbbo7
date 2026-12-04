// Pure voice logic with injected clocks and fakes: adaptive turn-taking (end of turn, chunks,
// backchannel grace, silence check-ins, the cap), mic states, barge-in, the streaming speech queue
// (gapless scheduling, one voice per interview, fallbacks), levels. Fake data only.
import { describe, expect, it, vi } from "vitest";
import { VOICE_CONFIG } from "@/lib/voice/config";
import { BACKCHANNELS, VOICE_PHRASES, pickBackchannel } from "@/lib/voice/phrases";
import { createBargeInDetector } from "../logic/barge-in";
import { createLevelStore, rmsLevel, smoothLevel } from "../logic/level";
import { MIC_COPY, micErrorStatus, micReducer, micTrouble, micUsable, voiceSupported, type MicEvent, type MicStatus } from "../logic/mic";
import { createSpeechQueue, type QueuePlayer, type QueueSources, type Scheduled } from "../logic/speech-queue";
import { createTurnTaker, type TurnEvent } from "../logic/turn-taking";
import { ALLOWED_SOURCES, VoiceSession, chooseEngine, pickFemaleVoice } from "../logic/voice-session";
import { listenContext } from "../use-voice-room";

const SPEECH = 0.3;
const QUIET = 0.01; // room tone: a signal, but not speech
const STEP = 33;
const T = VOICE_CONFIG.turn;

type Taker = ReturnType<typeof createTurnTaker>;
/** Feed a level for `ms` milliseconds at ~30 Hz; collect events with their times. */
function feed(d: Taker, clock: { t: number }, level: number, ms: number) {
  const out: { e: TurnEvent; at: number }[] = [];
  const end = clock.t + ms;
  while (clock.t < end) {
    clock.t += STEP;
    for (const e of d.push(level, clock.t)) out.push({ e, at: clock.t });
  }
  return out;
}
const names = (evs: { e: TurnEvent }[]) => evs.map((x) => x.e);
const first = (evs: { e: TurnEvent; at: number }[], e: TurnEvent) => evs.find((x) => x.e === e);

describe("turn-taking (end of turn)", () => {
  const setup = (ctx = {}) => {
    const d = createTurnTaker();
    const clock = { t: 1_000_000 };
    d.start(clock.t, ctx);
    return { d, clock };
  };

  it("ends a short answer after about 1.2 s of silence, then a short grace window", () => {
    const { d, clock } = setup();
    expect(names(feed(d, clock, SPEECH, 1500))).toEqual(["speech_start"]);
    const stop = clock.t;
    const evs = feed(d, clock, QUIET, 2500);
    const cand = first(evs, "end_candidate")!;
    expect(cand.at - stop).toBeGreaterThanOrEqual(T.baseEndMs);
    expect(cand.at - stop).toBeLessThan(T.baseEndMs + 2 * STEP);
    const end = first(evs, "end")!;
    expect(end.at - cand.at).toBeGreaterThanOrEqual(T.graceMs);
    expect(end.at - cand.at).toBeLessThan(T.graceMs + 2 * STEP);
    expect(d.ended).toBe(true);
  });

  it("pauses shorter than the threshold never end the turn (no fixed 3 s timeout either)", () => {
    const { d, clock } = setup();
    for (let i = 0; i < 4; i++) {
      feed(d, clock, SPEECH, 1000);
      // A long answer may be cut into chunks at these pauses, but the turn does not end.
      expect(names(feed(d, clock, QUIET, T.baseEndMs - 150))).not.toContain("end_candidate");
    }
    expect(d.ended).toBe(false);
  });

  it("silence before any speech never ends the turn (thinking time is free)", () => {
    const { d, clock } = setup();
    const evs = feed(d, clock, QUIET, 60_000);
    expect(names(evs)).not.toContain("end_candidate");
    expect(d.ended).toBe(false);
  });

  it("a trailing 'and...' / 'so' / 'um' gets up to 3.5 s; resuming cancels the turn end", () => {
    const { d, clock } = setup();
    feed(d, clock, SPEECH, 3200);
    const stop = clock.t;
    const evs = feed(d, clock, QUIET, T.chunkPauseMs + 100);
    expect(names(evs)).toContain("cut");
    d.cutPart(0);
    d.hint(0, "trailing");
    const more = feed(d, clock, QUIET, T.trailingEndMs - (clock.t - stop) - 100);
    expect(names(more)).not.toContain("end_candidate");
    expect(d.endThreshold(clock.t)).toBe(T.trailingEndMs);
    // They carry on: the next pause decides afresh.
    feed(d, clock, SPEECH, 800);
    expect(d.endThreshold(clock.t)).toBe(T.baseEndMs);
  });

  it("a clearly complete sentence ends a little sooner (~0.9 s)", () => {
    const { d, clock } = setup();
    feed(d, clock, SPEECH, 3500);
    const stop = clock.t;
    const evs = feed(d, clock, QUIET, T.chunkPauseMs + STEP);
    expect(names(evs)).toContain("cut");
    d.cutPart(0);
    d.hint(0, "complete");
    const rest = feed(d, clock, QUIET, 2000);
    const cand = first(rest, "end_candidate")!;
    expect(cand.at - stop).toBeGreaterThanOrEqual(T.completeEndMs);
    expect(cand.at - stop).toBeLessThan(T.baseEndMs);
  });

  it("waits for the last chunk's hint, but not forever", () => {
    const { d, clock } = setup();
    feed(d, clock, SPEECH, 3500);
    const stop = clock.t;
    const evs = feed(d, clock, QUIET, 4000);
    // No hint ever arrives (speech-to-text is slow): decided without it after hintWaitMs.
    const cand = first(evs, "end_candidate")!;
    expect(cand.at - stop).toBeGreaterThanOrEqual(T.hintWaitMs);
    expect(cand.at - stop).toBeLessThan(T.hintWaitMs + 2 * STEP);
  });

  it("a very short answer to a big question gets more time (~2.5 s)", () => {
    const { d, clock } = setup({ bigQuestion: true });
    feed(d, clock, SPEECH, 1200);
    const stop = clock.t;
    const evs = feed(d, clock, QUIET, 3500);
    const cand = first(evs, "end_candidate")!;
    expect(cand.at - stop).toBeGreaterThanOrEqual(T.shortAnswerEndMs);
    expect(cand.at - stop).toBeLessThan(T.shortAnswerEndMs + 2 * STEP);
  });

  it("speech during the grace window takes the turn back ('resumed'), then it ends later", () => {
    const { d, clock } = setup();
    feed(d, clock, SPEECH, 1500);
    const evs = feed(d, clock, QUIET, T.baseEndMs + 100);
    expect(names(evs)).toContain("end_candidate");
    const back = feed(d, clock, SPEECH, 600);
    expect(names(back)).toEqual(["resumed"]);
    expect(d.ended).toBe(false);
    const end = feed(d, clock, QUIET, 2500);
    expect(names(end)).toEqual(["end_candidate", "end"]);
  });

  it("cuts chunks at ~0.7 s pauses after enough speech, at most 12 a minute", () => {
    const { d, clock } = setup();
    let cuts = 0;
    for (let i = 0; i < 20; i++) {
      feed(d, clock, SPEECH, T.minChunkMs + 100);
      const evs = feed(d, clock, QUIET, T.chunkPauseMs + 2 * STEP);
      if (names(evs).includes("cut")) {
        cuts += 1;
        d.cutPart(cuts - 1);
        d.hint(cuts - 1, "trailing");
      }
    }
    // 20 pieces of ~3.9 s each is ~78 s: at most 12 cuts in the first minute, a few after it.
    expect(cuts).toBeGreaterThanOrEqual(12);
    expect(cuts).toBeLessThan(20);
    expect(d.ended).toBe(false);
  });

  it("short pauses or short speech never cut a chunk", () => {
    const { d, clock } = setup();
    feed(d, clock, SPEECH, 1500);
    expect(names(feed(d, clock, QUIET, T.chunkPauseMs + 100))).toEqual([]);
    feed(d, clock, SPEECH, 2500);
    expect(names(feed(d, clock, QUIET, T.chunkPauseMs - 100))).toEqual([]);
  });

  it("'Take your time' once at ~9 s and 'Still with me?' once at ~25 s of silence before any answer", () => {
    const { d, clock } = setup();
    const evs = feed(d, clock, QUIET, 60_000);
    expect(names(evs)).toEqual(["take_your_time", "still_with_me"]);
    expect(first(evs, "take_your_time")!.at - 1_000_000).toBeGreaterThanOrEqual(T.takeYourTimeMs);
    expect(first(evs, "still_with_me")!.at - 1_000_000).toBeGreaterThanOrEqual(T.stillWithMeMs);
  });

  it("after 'give me a moment' it waits quietly (~60 s) before checking in", () => {
    const { d, clock } = setup({ patientMs: T.momentWaitMs });
    expect(names(feed(d, clock, QUIET, T.momentWaitMs - 1000))).toEqual([]);
    expect(names(feed(d, clock, QUIET, 2000))).toEqual(["still_with_me"]);
  });

  it("caps the answer at 180 s even while the candidate is still talking", () => {
    const { d, clock } = setup();
    const evs = feed(d, clock, SPEECH, VOICE_CONFIG.maxAnswerMs + 500);
    const cap = first(evs, "cap")!;
    expect(cap.at - 1_000_000).toBeGreaterThanOrEqual(VOICE_CONFIG.maxAnswerMs);
    expect(d.ended).toBe(true);
  });

  it("clicks shorter than the minimum speech time are not speech", () => {
    const { d, clock } = setup();
    feed(d, clock, SPEECH, VOICE_CONFIG.minSpeechMs - STEP);
    feed(d, clock, QUIET, 3000);
    expect(d.hasSpeech).toBe(false);
  });

  it("reports no signal after 6 s of a dead mic, and when it comes back", () => {
    const { d, clock } = setup();
    expect(names(feed(d, clock, 0, VOICE_CONFIG.noSignalMs + 100))).toEqual(["no_signal"]);
    expect(names(feed(d, clock, QUIET, 100))).toEqual(["signal_back"]);
  });

  it("tracks the peak level and whether speech is left uncut", () => {
    const { d, clock } = setup();
    feed(d, clock, 0.5, 400);
    expect(d.peak).toBe(0.5);
    expect(d.uncut).toBe(true);
    d.cutNow();
    expect(d.uncut).toBe(false);
  });

  it("how to listen after a message: big questions and 'take your time' change it", () => {
    expect(listenContext("Why?").bigQuestion).toBe(false);
    expect(listenContext("Walk me through how you would design the caching layer for a busy read-heavy service.").bigQuestion).toBe(true);
    expect(listenContext("Sure, take your time.").patientMs).toBe(T.momentWaitMs);
    expect(listenContext("Okay.").patientMs).toBeUndefined();
  });
});

describe("backchannels", () => {
  it("at least 8 neutral lines, all pre-generated clips, never the same twice in a row", () => {
    expect(BACKCHANNELS.length).toBeGreaterThanOrEqual(8);
    for (const b of BACKCHANNELS) expect(VOICE_PHRASES).toContain(b);
    for (const b of BACKCHANNELS) expect(b).not.toMatch(/\b(great|good|excellent|perfect|correct|wrong|exactly|nice)\b/i);
    let prev: string | null = null;
    for (let i = 0; i < 200; i++) {
      const next = pickBackchannel(prev, Math.random());
      expect(next).not.toBe(prev);
      prev = next;
    }
  });
});

describe("mic state machine", () => {
  const run = (events: MicEvent[], from: MicStatus = "idle") => events.reduce(micReducer, from);
  const err = (name: string) => ({ type: "error" as const, error: { name } });

  it("granted: idle -> requesting -> ready", () => {
    expect(run([{ type: "request" }])).toBe("requesting");
    expect(run([{ type: "request" }, { type: "granted" }])).toBe("ready");
  });

  it("denied and no input device map from getUserMedia errors", () => {
    expect(run([{ type: "request" }, err("NotAllowedError")])).toBe("denied");
    expect(run([{ type: "request" }, err("SecurityError")])).toBe("denied");
    expect(run([{ type: "request" }, err("NotFoundError")])).toBe("no_device");
    expect(run([{ type: "request" }, err("NotReadableError")])).toBe("no_device");
    expect(micErrorStatus(new Error("x"))).toBe("no_device");
    // Denied can be retried.
    expect(run([{ type: "request" }, { type: "granted" }], "denied")).toBe("ready");
  });

  it("muted and unmuted", () => {
    expect(run([{ type: "muted" }], "ready")).toBe("muted");
    expect(run([{ type: "muted" }, { type: "unmuted" }], "ready")).toBe("ready");
    expect(run([{ type: "muted" }], "idle")).toBe("idle");
  });

  it("no signal and back", () => {
    expect(run([{ type: "no_signal" }], "ready")).toBe("no_signal");
    expect(run([{ type: "no_signal" }, { type: "signal" }], "ready")).toBe("ready");
  });

  it("lost mid-interview, then reconnected", () => {
    expect(run([{ type: "ended" }], "ready")).toBe("lost");
    expect(run([{ type: "ended" }], "muted")).toBe("lost");
    expect(run([{ type: "request" }, { type: "granted" }], "lost")).toBe("ready");
  });

  it("unsupported stays unsupported (typing only)", () => {
    expect(run([{ type: "request" }, { type: "granted" }, { type: "reset" }], "unsupported")).toBe("unsupported");
    expect(voiceSupported({ hasGetUserMedia: true, hasMediaRecorder: false, hasAudioContext: true })).toBe(false);
    expect(voiceSupported({ hasGetUserMedia: true, hasMediaRecorder: true, hasAudioContext: true, isSecureContext: false })).toBe(false);
    expect(voiceSupported({ hasGetUserMedia: true, hasMediaRecorder: true, hasAudioContext: true })).toBe(true);
  });

  it("usable and trouble states", () => {
    expect(["ready", "muted", "no_signal"].every((s) => micUsable(s as MicStatus))).toBe(true);
    expect(["idle", "requesting", "denied", "no_device", "lost", "unsupported"].some((s) => micUsable(s as MicStatus))).toBe(false);
    expect(["denied", "no_device", "muted", "no_signal", "lost"].every((s) => micTrouble(s as MicStatus))).toBe(true);
  });

  it("the copy is calm: no blame, no errors, always a way forward", () => {
    for (const { title, body } of Object.values(MIC_COPY)) {
      expect(`${title} ${body}`).not.toMatch(/\b(error|fail(ed|ure)?|wrong|invalid|you must|denied)\b/i);
    }
    for (const k of ["denied", "no_device", "muted", "no_signal", "lost"] as const) expect(MIC_COPY[k].body).toMatch(/type/i);
  });
});

describe("barge-in", () => {
  it("stops the interviewer when the candidate talks over them for long enough", () => {
    const b = createBargeInDetector();
    let t = 0;
    let fired = false;
    for (let i = 0; i < 20 && !fired; i++) fired = b.push(0.4, 0.2, (t += STEP));
    expect(fired).toBe(true);
    expect(t).toBeGreaterThanOrEqual(VOICE_CONFIG.bargeInMs);
    expect(b.push(0.4, 0.2, (t += STEP))).toBe(false); // once only
  });

  it("ignores short bursts and the interviewer's own echo", () => {
    const b = createBargeInDetector();
    let t = 0;
    for (let i = 0; i < 5; i++) expect(b.push(0.4, 0.1, (t += STEP))).toBe(false);
    expect(b.push(0.01, 0.1, (t += STEP))).toBe(false);
    // Echo: the mic is loud only because the output is louder.
    for (let i = 0; i < 40; i++) expect(b.push(0.2, 0.6, (t += STEP))).toBe(false);
    // Too quiet to be a deliberate interruption.
    for (let i = 0; i < 40; i++) expect(b.push(0.08, 0, (t += STEP))).toBe(false);
  });

  it("reset() arms it again for the next message", () => {
    const b = createBargeInDetector({ sustainMs: 0 });
    expect(b.push(0.5, 0, 1)).toBe(true);
    b.reset();
    expect(b.push(0.5, 0, 2)).toBe(true);
  });
});

describe("speech queue (streaming, gapless, one voice)", () => {
  type B = { id: string; ms: number };
  const make = (o: { clips?: string[]; kokoro?: "ready" | "never" | "fails" | "slow" | "none"; fallback?: boolean; engine?: "kokoro" | "browser" | "text"; synthMs?: number } = {}) => {
    const log: string[] = [];
    const t0 = 1000;
    let clock = t0;
    const now = () => clock;
    let tail = 0;
    const session = new VoiceSession({ kokoroUsable: (o.engine ?? "kokoro") === "kokoro", femaleBrowserVoice: o.engine === "browser" });
    const sources: QueueSources<B> = {
      clip: vi.fn(async (s: string) => ((o.clips ?? []).includes(s) ? { id: `clip:${s}`, ms: 500 } : null)),
      kokoro:
        o.kokoro === "none"
          ? null
          : {
              whenReady: async () => o.kokoro !== "never",
              synth: vi.fn(async (s: string) => {
                if (o.kokoro === "fails") throw new Error("model failed");
                if (o.kokoro === "slow") await new Promise((r) => setTimeout(r, 60));
                await new Promise((r) => setTimeout(r, o.synthMs ?? 1));
                return { id: `kokoro:${s}`, ms: 500 };
              }),
            },
      fallbackClip: vi.fn(async () => (o.fallback === false ? null : { id: "fallback", ms: 400 })),
      browser: { speak: vi.fn(async (s: string) => void log.push(`browser ${s}`)) },
    };
    const fades: number[] = [];
    const player: QueuePlayer<B> = {
      // A fake audio clock: each buffer starts right after the last one (plus the gap), like Web Audio.
      enqueue(b): Scheduled {
        const start = Math.max(clock, tail ? tail + 160 : clock);
        tail = start + b.ms;
        log.push(`play ${b.id}`);
        const end = tail;
        // Like real audio, "ended" comes later than the start (never synchronously).
        return { startAt: start, endAt: end, ended: new Promise((r) => setTimeout(() => r(end), 2)) };
      },
      fadeOut: (ms) => void fades.push(ms),
    };
    const ac = new AbortController();
    const captions: string[] = [];
    const q = createSpeechQueue<B>({
      session,
      sources,
      player,
      signal: ac.signal,
      now,
      kokoroWaitMs: 30,
      sentenceGapMs: 160,
      interruptFadeMs: 50,
      readMsPerWord: 1,
      onSentence: (text, _src, forced) => captions.push(`${forced ? "cc " : ""}${text}`),
    });
    return { q, log, session, ac, fades, captions, sources, advance: (ms: number) => (clock += ms) };
  };
  const all = ["Thanks for that.", "How would you cache this?", "Why that way?"];

  it("speaks sentences as they arrive, in order, scheduled back to back (no gaps beyond the breath)", async () => {
    const { q, log } = make({ clips: [all[0]], kokoro: "ready" });
    q.push({ text: all[0] });
    await new Promise((r) => setTimeout(r, 5));
    q.push({ text: all[1] });
    q.push({ text: all[2] });
    q.end();
    const r = await q.done;
    expect(log).toEqual([`play clip:${all[0]}`, `play kokoro:${all[1]}`, `play kokoro:${all[2]}`]);
    expect(r.sentences).toBe(3);
    expect(r.maxGapMs).toBe(0);
    expect(r.sources).toEqual(["clip", "kokoro", "kokoro"]);
  });

  it("the next sentence is made while the current one plays (speak-ahead), not after it ends", async () => {
    const { q, sources, log } = make({ kokoro: "ready", synthMs: 20 });
    const t0 = Date.now();
    for (const s of all) q.push({ text: s });
    q.end();
    await q.done;
    // Each fake sentence plays for 500 ms; all three were made back to back in far less time.
    expect((sources.kokoro!.synth as ReturnType<typeof vi.fn>).mock.calls.length).toBe(3);
    expect(Date.now() - t0).toBeLessThan(400);
    expect(log).toEqual(all.map((s) => `play kokoro:${s}`));
  });

  it("a slowed rephrase never uses the normal-speed clip", async () => {
    const { q, log } = make({ clips: all, kokoro: "ready" });
    q.push({ text: all[1], slow: true });
    q.end();
    await q.done;
    expect(log).toEqual([`play kokoro:${all[1]}`]);
  });

  it("Kokoro late or failing: retried once, then the pre-generated af_heart line plus a caption, never another voice", async () => {
    const { q, log, session, captions } = make({ kokoro: "fails" });
    q.push({ text: all[1] });
    q.end();
    const r = await q.done;
    await new Promise((r) => setTimeout(r, 5)); // captions follow the audio clock
    expect(log).toEqual(["play fallback"]);
    expect(r.sources).toEqual(["fallback_clip"]);
    expect(captions).toEqual([`cc ${all[1]}`]);
    const turn = session.takeTurnLog();
    expect(turn.fallbacks).toBe(2); // the retry and the fallback line
    expect(turn.autoCaption).toBe(true);
    expect(log.some((l) => l.startsWith("browser"))).toBe(false);
  });

  it("the fallback line is said once per reply; later misses only go on screen, without another wait", async () => {
    const { q, log, captions, sources } = make({ kokoro: "fails" });
    q.push({ text: all[1] });
    q.push({ text: all[2] });
    q.end();
    const r = await q.done;
    await new Promise((r) => setTimeout(r, 5));
    expect(log).toEqual(["play fallback"]);
    expect(captions).toEqual([`cc ${all[1]}`, `cc ${all[2]}`]);
    expect(r.sources).toEqual(["fallback_clip", "fallback_clip"]);
    expect(r.autoCaption).toBe(true);
    // Kokoro was asked for the first sentence only (twice: the try and the retry).
    expect((sources.kokoro!.synth as ReturnType<typeof vi.fn>).mock.calls.length).toBe(2);
  });

  it("a Kokoro that never loads in a kokoro session still never switches to the browser voice", async () => {
    const { q, log, session } = make({ kokoro: "never", clips: [all[0]] });
    for (const s of all) q.push({ text: s });
    q.end();
    await q.done;
    expect(log.some((l) => l.startsWith("browser"))).toBe(false);
    expect(session.history.every((s) => ALLOWED_SOURCES.kokoro.includes(s))).toBe(true);
  });

  it("a browser-voice session uses only the browser voice, clips included", async () => {
    const { q, log, session } = make({ engine: "browser", clips: all });
    for (const s of all) q.push({ text: s });
    q.end();
    await q.done;
    expect(log).toEqual(all.map((s) => `browser ${s}`));
    expect(session.history).toEqual(["browser", "browser", "browser"]);
  });

  it("a text session voices nothing and shows each sentence as a caption", async () => {
    const { q, log, captions } = make({ engine: "text", clips: all });
    for (const s of all) q.push({ text: s });
    q.end();
    await q.done;
    expect(log).toEqual([]);
    expect(captions).toEqual(all.map((s) => `cc ${s}`));
  });

  it("mixing engines is impossible: recording a foreign source throws (a test failure, not a fallback)", () => {
    const s = new VoiceSession({ kokoroUsable: true, femaleBrowserVoice: true });
    expect(s.engine).toBe("kokoro");
    s.record("clip");
    s.record("kokoro");
    expect(() => s.record("browser")).toThrow(/voice mix/);
    const b = new VoiceSession({ kokoroUsable: false, femaleBrowserVoice: true });
    expect(() => b.record("clip")).toThrow(/voice mix/);
  });

  it("an interruption fades out over 50 ms and stops the queue", async () => {
    const { q, ac, fades } = make({ clips: all });
    q.push({ text: all[0] });
    ac.abort();
    q.push({ text: all[1] });
    q.end();
    const r = await q.done;
    expect(fades).toEqual([50]);
    expect(r.stopped).toBe(true);
  });

  it("only one reply's sentences are in a queue: nothing stacks after end()", async () => {
    const { q, log } = make({ clips: all });
    q.push({ text: all[0] });
    q.end();
    q.push({ text: all[1] });
    await q.done;
    expect(log).toEqual([`play clip:${all[0]}`]);
  });
});

describe("one voice for the interview", () => {
  it("kokoro whenever it can load; else a female browser voice; else text", () => {
    expect(chooseEngine({ kokoroUsable: true, femaleBrowserVoice: true })).toBe("kokoro");
    expect(chooseEngine({ kokoroUsable: false, femaleBrowserVoice: true })).toBe("browser");
    expect(chooseEngine({ kokoroUsable: false, femaleBrowserVoice: false })).toBe("text");
  });

  it("only female English browser voices are ever picked", () => {
    const v = (name: string, lang = "en-US") => ({ name, lang });
    expect(pickFemaleVoice([v("Microsoft David - English (United States)"), v("Microsoft Zira - English (United States)")])?.name).toMatch(/Zira/);
    expect(pickFemaleVoice([v("Google UK English Male", "en-GB"), v("Google UK English Female", "en-GB")])?.name).toBe("Google UK English Female");
    expect(pickFemaleVoice([v("Alex"), v("Daniel", "en-GB")])).toBeNull();
    expect(pickFemaleVoice([v("Amélie", "fr-CA")])).toBeNull();
    expect(pickFemaleVoice([v("Samantha"), v("Karen", "en-AU")])?.name).toBe("Samantha");
  });
});

describe("levels", () => {
  it("rms level: silence 0, a full-scale sine near 1 after mapping, clamped", () => {
    expect(rmsLevel(new Float32Array(512))).toBe(0);
    const sine = Float32Array.from({ length: 1024 }, (_, i) => 0.1 * Math.sin(i / 5));
    expect(rmsLevel(sine)).toBeGreaterThan(0.2);
    expect(rmsLevel(Float32Array.from({ length: 64 }, () => 1))).toBe(1);
  });

  it("smoothing rises faster than it falls", () => {
    const up = smoothLevel(0, 1, 33);
    const down = 1 - smoothLevel(1, 0, 33);
    expect(up).toBeGreaterThan(down);
  });

  it("level store notifies only on a real change", () => {
    const s = createLevelStore(0);
    const fn = vi.fn();
    s.subscribe(fn);
    s.set(0.001);
    s.set(0.5);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(s.get()).toBe(0.5);
  });
});
