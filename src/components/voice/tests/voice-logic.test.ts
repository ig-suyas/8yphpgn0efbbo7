// Pure voice logic: end-of-speech detection (injected clock), mic states, barge-in, the speech
// fallback chain (mocked sources), levels. Fake data only.
import { describe, expect, it, vi } from "vitest";
import { VOICE_CONFIG } from "@/lib/voice/config";
import { createBargeInDetector } from "../logic/barge-in";
import { createEndpointDetector, type EndpointEvent } from "../logic/endpoint";
import { createLevelStore, rmsLevel, smoothLevel } from "../logic/level";
import { MIC_COPY, micErrorStatus, micReducer, micTrouble, micUsable, voiceSupported, type MicEvent, type MicStatus } from "../logic/mic";
import { chooseVoice, speakMessage, type SpeechSources } from "../logic/speaker";

const SPEECH = 0.3;
const QUIET = 0.01; // room tone: a signal, but not speech
const STEP = 33;

/** Feed a level for `ms` milliseconds at ~30 Hz; collect events with their times. */
function feed(d: ReturnType<typeof createEndpointDetector>, clock: { t: number }, level: number, ms: number) {
  const out: { e: EndpointEvent; at: number }[] = [];
  const end = clock.t + ms;
  while (clock.t < end) {
    clock.t += STEP;
    for (const e of d.push(level, clock.t)) out.push({ e, at: clock.t });
  }
  return out;
}

describe("end-of-speech detector", () => {
  const setup = () => {
    const d = createEndpointDetector();
    const clock = { t: 1_000_000 };
    d.start(clock.t);
    return { d, clock };
  };

  it("ends the answer after 3 s of silence following speech", () => {
    const { d, clock } = setup();
    expect(feed(d, clock, SPEECH, 2000).map((x) => x.e)).toEqual(["speech_start"]);
    const quietFrom = clock.t;
    const events = feed(d, clock, QUIET, 4000);
    const end = events.find((x) => x.e === "end");
    expect(end).toBeDefined();
    expect(end!.at - quietFrom).toBeGreaterThanOrEqual(VOICE_CONFIG.endSilenceMs);
    expect(end!.at - quietFrom).toBeLessThan(VOICE_CONFIG.endSilenceMs + 2 * STEP);
    expect(d.ended).toBe(true);
  });

  it("short pauses (up to just under 3 s) never end the turn", () => {
    const { d, clock } = setup();
    feed(d, clock, SPEECH, 1000);
    for (const pause of [500, 1500, 2800, 2900]) {
      expect(feed(d, clock, QUIET, pause).map((x) => x.e)).not.toContain("end");
      feed(d, clock, SPEECH, 600);
    }
    expect(d.ended).toBe(false);
  });

  it("silence before any speech never ends the turn (thinking time is free)", () => {
    const { d, clock } = setup();
    const events = feed(d, clock, QUIET, 30_000).map((x) => x.e);
    expect(events).not.toContain("end");
    expect(events).not.toContain("cap");
    expect(d.hasSpeech).toBe(false);
  });

  it("submits at the 180 s cap even while the candidate is still talking", () => {
    const { d, clock } = setup();
    const startAt = clock.t;
    const events = feed(d, clock, SPEECH, 200_000);
    const cap = events.find((x) => x.e === "cap");
    expect(cap).toBeDefined();
    expect(cap!.at - startAt).toBeGreaterThanOrEqual(VOICE_CONFIG.maxAnswerMs);
    expect(cap!.at - startAt).toBeLessThan(VOICE_CONFIG.maxAnswerMs + 300);
    expect(events.filter((x) => x.e === "cap")).toHaveLength(1);
    expect(events.map((x) => x.e)).not.toContain("end");
  });

  it("clicks shorter than the minimum speech time are not speech", () => {
    const { d, clock } = setup();
    feed(d, clock, SPEECH, 66);
    feed(d, clock, QUIET, 200);
    expect(d.hasSpeech).toBe(false);
  });

  it("reports no signal after 6 s of a dead mic, and when it comes back", () => {
    const { d, clock } = setup();
    const events = feed(d, clock, 0, 7000);
    const ns = events.find((x) => x.e === "no_signal");
    expect(ns).toBeDefined();
    expect(ns!.at - 1_000_000).toBeGreaterThanOrEqual(VOICE_CONFIG.noSignalMs);
    expect(events.filter((x) => x.e === "no_signal")).toHaveLength(1);
    expect(feed(d, clock, QUIET, 100).map((x) => x.e)).toEqual(["signal_back"]);
  });

  it("asks 'are you still there' once after the long silence, and restarts the recorder when idle", () => {
    const { d, clock } = setup();
    const events = feed(d, clock, QUIET, VOICE_CONFIG.idleRestartMs + 1000).map((x) => x.e);
    expect(events.filter((e) => e === "still_there")).toHaveLength(1);
    expect(events).toContain("restart");
  });

  it("resume() after the prompt restarts the silence clock", () => {
    const { d, clock } = setup();
    feed(d, clock, SPEECH, 500);
    feed(d, clock, QUIET, 2500);
    d.resume(clock.t);
    expect(feed(d, clock, QUIET, 2500).map((x) => x.e)).not.toContain("end");
  });

  it("tracks the peak level (sent with the clip)", () => {
    const { d, clock } = setup();
    feed(d, clock, 0.2, 100);
    feed(d, clock, 0.7, 100);
    feed(d, clock, 0.1, 100);
    expect(d.peak).toBeCloseTo(0.7);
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

describe("speech pipeline (fallback chain)", () => {
  type B = { id: string };
  const make = (o: { clips?: string[]; kokoroReady?: boolean; kokoroFails?: boolean; clipFails?: boolean; synth?: boolean } = {}) => {
    const log: string[] = [];
    const sources: SpeechSources<B> = {
      hasClip: async (s) => (o.clips ?? []).includes(s),
      clip: vi.fn(async (s: string) => {
        if (o.clipFails) throw new Error("fetch failed");
        log.push(`prep clip ${s}`);
        return { id: `clip:${s}` };
      }),
      kokoro: {
        ready: () => !!o.kokoroReady,
        synth: vi.fn(async (s: string) => {
          if (o.kokoroFails) throw new Error("model failed");
          log.push(`prep kokoro ${s}`);
          return { id: `kokoro:${s}` };
        }),
      },
      synth:
        o.synth === false
          ? null
          : {
              available: () => true,
              speak: vi.fn(async (s: string) => {
                log.push(`synth ${s}`);
              }),
            },
    };
    const player = {
      play: vi.fn(async (b: B) => {
        log.push(`play ${b.id}`);
      }),
    };
    return { sources, player, log };
  };
  const text = "Thank you. How would you cache this? Why that way?";
  const all = ["Thank you.", "How would you cache this?", "Why that way?"];

  it("1: plays pre-generated clips when every sentence has one", async () => {
    const { sources, player, log } = make({ clips: all });
    const r = await speakMessage(text, { sources, player, signal: new AbortController().signal });
    expect(r.voice).toBe("clips");
    expect(r.sources).toEqual(["clip", "clip", "clip"]);
    expect(log.filter((l) => l.startsWith("play"))).toEqual(all.map((s) => `play clip:${s}`));
  });

  it("2: uses Kokoro for sentences without a clip when the model is ready (clips still win)", async () => {
    const { sources, player } = make({ clips: ["Thank you."], kokoroReady: true });
    const r = await speakMessage(text, { sources, player, signal: new AbortController().signal });
    expect(r.voice).toBe("kokoro");
    expect(r.sources).toEqual(["clip", "kokoro", "kokoro"]);
  });

  it("3: the whole message uses the basic voice when Kokoro is not ready (one voice per message)", async () => {
    const { sources, player } = make({ clips: ["Thank you."], kokoroReady: false });
    const r = await speakMessage(text, { sources, player, signal: new AbortController().signal });
    expect(r.voice).toBe("basic");
    expect(r.sources).toEqual(["synth", "synth", "synth"]);
    expect(player.play).not.toHaveBeenCalled();
  });

  it("basic voice chosen by the candidate never waits for Kokoro", async () => {
    const { sources, player } = make({ kokoroReady: true });
    const r = await speakMessage(text, { sources, player, signal: new AbortController().signal, basicOnly: true });
    expect(r.voice).toBe("basic");
    expect(sources.kokoro!.synth).not.toHaveBeenCalled();
  });

  it("a failing clip falls back to Kokoro, a failing Kokoro falls back to the basic voice", async () => {
    const a = make({ clips: all, clipFails: true, kokoroReady: true });
    expect((await speakMessage(text, { ...a, signal: new AbortController().signal })).sources).toEqual(["kokoro", "kokoro", "kokoro"]);
    const b = make({ kokoroReady: true, kokoroFails: true });
    expect((await speakMessage(text, { ...b, signal: new AbortController().signal })).sources).toEqual(["synth", "synth", "synth"]);
  });

  it("a failing playback falls back to the basic voice for that sentence", async () => {
    const { sources, player } = make({ clips: all });
    player.play.mockRejectedValueOnce(new Error("decode"));
    const r = await speakMessage(text, { sources, player, signal: new AbortController().signal });
    expect(r.sources).toEqual(["synth", "clip", "clip"]);
  });

  it("with nothing that can speak, clips play and the rest stays on screen as text", async () => {
    const { sources, player } = make({ clips: ["Thank you."], synth: false });
    const r = await speakMessage(text, { sources, player, signal: new AbortController().signal });
    expect(r.sources).toEqual(["clip", "skip", "skip"]);
    expect(chooseVoice([true, false], false, false)).toBe("clips");
  });

  it("the first sentence starts playing while the next one is prepared (lookahead 1)", async () => {
    const { sources, player, log } = make({ kokoroReady: true });
    await speakMessage(text, { sources, player, signal: new AbortController().signal });
    expect(log.indexOf(`prep kokoro ${all[1]}`)).toBeLessThan(log.indexOf(`play kokoro:${all[0]}`));
    expect(log.indexOf(`play kokoro:${all[0]}`)).toBeLessThan(log.indexOf(`prep kokoro ${all[2]}`));
  });

  it("Kokoro too slow for the first sentence: the whole message uses the basic voice instead of a silence", async () => {
    const { sources, player } = make({ clips: ["Thank you."], kokoroReady: true });
    (sources.kokoro!.synth as ReturnType<typeof vi.fn>).mockImplementation(() => new Promise(() => {}));
    const r = await speakMessage(text, { sources, player, signal: new AbortController().signal, kokoroFirstMs: 30 });
    expect(r.voice).toBe("basic");
    expect(r.sources).toEqual(["synth", "synth", "synth"]);
    expect(player.play).not.toHaveBeenCalled();
  });

  it("Kokoro within the time limit keeps the full voice", async () => {
    const { sources, player } = make({ clips: ["Thank you."], kokoroReady: true });
    const r = await speakMessage(text, { sources, player, signal: new AbortController().signal, kokoroFirstMs: 1000 });
    expect(r.sources).toEqual(["clip", "kokoro", "kokoro"]);
  });

  it("stops at once when aborted (barge-in)", async () => {
    const { sources, player } = make({ clips: all });
    const ac = new AbortController();
    player.play.mockImplementationOnce(async () => {
      ac.abort();
    });
    const r = await speakMessage(text, { sources, player, signal: ac.signal });
    expect(r.stopped).toBe(true);
    expect(player.play).toHaveBeenCalledTimes(1);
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
