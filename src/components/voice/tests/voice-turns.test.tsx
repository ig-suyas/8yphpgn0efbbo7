// @vitest-environment happy-dom
// The voice controller across turns, with the browser adapters (Web Audio, mic, clips, Kokoro,
// speechSynthesis) mocked and a scripted mic level: the reply is spoken as it streams in, the mic
// listens, the turn ends on its own after the candidate stops (no "I'm done"), long answers are sent
// in chunks, a backchannel plays (and is cancelled if they carry on), talking over the interviewer
// fades it out, and the latest message is the only one ever spoken. Real time, so a few seconds each.
import { act, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BACKCHANNELS, SOUND_CHECK_LINE } from "@/lib/voice/phrases";
import { createLevelStore } from "../logic/level";
import type { MicEvent } from "../logic/mic";
import { useVoiceRoom, type AnswerChunk, type AnswerEnd, type VoiceRoom } from "../use-voice-room";

/** Everything the fake audio clock played, in order. */
const played: string[] = [];
const fades: number[] = [];
const mic = { level: 0 };
/** How long each fake sentence plays (ms). */
const audio = { ms: 40 };

vi.mock("../browser/audio-engine", () => ({
  AudioEngine: class {
    output = createLevelStore(Number.NaN);
    private tail = 0;
    private live = 0;
    unlock() {
      return {} as AudioContext;
    }
    onRecreate() {
      return () => {};
    }
    enqueue(buffer: { sentence: string }, signal: AbortSignal) {
      const now = performance.now();
      const start = Math.max(now, this.tail);
      const end = start + audio.ms;
      this.tail = end;
      this.live += 1;
      const ended = new Promise<number>((resolve) => {
        const done = () => {
          clearTimeout(t);
          this.live -= 1;
          if (!this.live) this.output.set(Number.NaN);
          resolve(performance.now());
        };
        const t = setTimeout(done, end - now);
        signal.addEventListener("abort", done, { once: true });
      });
      setTimeout(() => {
        if (signal.aborted) return;
        played.push(buffer.sentence);
        this.output.set(0.1);
      }, start - now);
      return { startAt: start, endAt: end, ended };
    }
    play(buffer: { sentence: string }, signal: AbortSignal) {
      return this.enqueue(buffer, signal).ended;
    }
    fadeOut(ms = 50) {
      fades.push(ms);
      this.tail = 0;
    }
    stop() {}
    close() {}
  },
}));
vi.mock("../browser/mic-input", () => ({
  browserSupportsVoice: () => true,
  MicInput: class {
    open = false;
    private n = 0;
    constructor(private readonly onEvent: (e: MicEvent) => void) {}
    async start() {
      this.open = true;
      this.onEvent({ type: "granted" });
      return true;
    }
    level() {
      return mic.level;
    }
    startRecording() {
      return true;
    }
    async cut() {
      this.n += 1;
      return { blob: new Blob([`piece ${this.n}`], { type: "audio/webm" }), durationMs: 1000 };
    }
    async stopRecording() {
      return null;
    }
    discardRecording() {}
    reattach() {}
    close() {
      this.open = false;
    }
  },
}));
vi.mock("../browser/clips", () => ({
  createClipSource: () => ({
    preload: async () => {},
    hasClip: async () => true,
    clip: async (sentence: string) => ({ sentence }),
  }),
}));
vi.mock("../browser/kokoro", () => ({
  createKokoroClient: () => ({
    load() {},
    status: () => ({ state: "ready", progress: 1 }),
    subscribe: () => () => {},
    ready: () => true,
    whenReady: async () => true,
    synth: async (sentence: string) => ({ sentence }),
    dispose() {},
  }),
}));
vi.mock("../browser/synth", () => ({
  createSynthSource: () => ({ available: () => false, speak: async () => {} }),
  loadBrowserVoices: async () => {},
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const MESSAGES = ["First question here.", "Thanks. Second question here.", "Okay. Third question here."];

let root: Root | null = null;
let host: HTMLDivElement;
const live = {} as {
  voice: VoiceRoom;
  chunks: AnswerChunk[];
  ends: AnswerEnd[];
  fail: (f: boolean) => void;
};

function Harness() {
  const [i, setI] = useState(0);
  const [turnKey, setTurnKey] = useState(1);
  const [ready, setReady] = useState(true);
  const [chunks] = useState<AnswerChunk[]>([]);
  const [ends] = useState<AnswerEnd[]>([]);
  const [fail, setFail] = useState(false);
  const voice = useVoiceRoom({
    interviewId: "test-voice-turns",
    message: MESSAGES[i],
    turnKey,
    ready,
    onChunk: async (c) => {
      chunks.push(c);
      return "complete";
    },
    onAnswerEnd: (e) => {
      ends.push(e);
      setReady(false);
      setTimeout(() => {
        if (fail) {
          setReady(true);
          return;
        }
        // A streamed reply: sentences first, then the turn.
        const next = MESSAGES[i + 1];
        const sink = voice.reply();
        for (const s of next.split(/(?<=\.)\s+/)) sink.say(s);
        void sink.end({ message: next, done: false });
        setI((n) => n + 1);
        setTurnKey((k) => k + 1);
        setReady(true);
      }, 50);
    },
  });
  useEffect(() => {
    live.voice = voice;
    live.chunks = chunks;
    live.ends = ends;
    live.fail = setFail;
  }, [voice, chunks, ends]);
  return null;
}

/** Let time pass in small steps, so React renders between them like in a browser. */
async function wait(ms = 0) {
  const end = performance.now() + ms;
  do {
    await act(async () => {
      await new Promise((r) => setTimeout(r, Math.min(40, Math.max(0, end - performance.now()))));
    });
  } while (performance.now() < end);
}

/** Hold the mic level for `ms`. */
async function say(level: number, ms: number) {
  mic.level = level;
  await wait(ms);
}

beforeEach(() => {
  // Kokoro runs in a worker: the mocked client stands in for it.
  vi.stubGlobal("Worker", class {});
  played.length = 0;
  fades.length = 0;
  mic.level = 0.01;
  audio.ms = 40;
  sessionStorage.clear();
  host = document.createElement("div");
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host);
    root.render(<Harness />);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  act(() => root?.unmount());
  root = null;
  host.remove();
});

async function startInterview(test = false) {
  await wait();
  expect(live.voice.mode).toBe("voice");
  act(() => live.voice.start({ test }));
  await wait(20);
  await wait(150);
}

describe("voice turns", () => {
  it("Start is the whole sound check: one line in the interview's voice, then the first question", async () => {
    await startInterview(true);
    await wait(150);
    expect(played).toEqual([SOUND_CHECK_LINE, "First question here."]);
    expect(live.voice.checked).toBe(true);
    expect(live.voice.starting).toBe(false);
  });

  it("speaks the message, then listens", async () => {
    await startInterview();
    expect(played).toEqual(["First question here."]);
    expect(live.voice.turn).toBe("listening");
    expect(live.voice.engine).toBe("kokoro");
  });

  it("a short answer ends on its own after the pause; the streamed reply is spoken; it listens again", async () => {
    await startInterview();
    await say(0.3, 1000);
    await say(0.01, 1000);
    expect(live.ends).toHaveLength(0); // ~1.2 s of silence is needed
    await say(0.01, 1200);
    expect(live.ends).toHaveLength(1);
    expect(live.ends[0].parts).toBe(1);
    expect(live.chunks).toHaveLength(1);
    // A one-second answer gets no backchannel.
    expect(played.some((p) => BACKCHANNELS.includes(p))).toBe(false);
    await wait(400);
    expect(played).toEqual(["First question here.", "Thanks.", "Second question here."]);
    expect(live.voice.turn).toBe("listening");
  }, 15_000);

  it("a long answer goes up in chunks cut at pauses, with a backchannel at the end", async () => {
    await startInterview();
    await say(0.3, 3300);
    await say(0.01, 900); // a natural pause: a chunk is cut and uploaded
    expect(live.chunks).toHaveLength(1);
    await say(0.3, 1200);
    await say(0.01, 2200);
    expect(live.chunks.map((c) => c.part)).toEqual([0, 1]);
    expect(live.ends).toHaveLength(1);
    expect(live.ends[0].parts).toBe(2);
    expect(played.some((p) => BACKCHANNELS.includes(p))).toBe(true);
    await wait(400);
    expect(played.slice(-2)).toEqual(["Thanks.", "Second question here."]);
  }, 20_000);

  it("carrying on right after the backchannel cancels it and keeps listening", async () => {
    await startInterview();
    audio.ms = 600; // a backchannel long enough to interrupt
    await say(0.3, 3300);
    await say(0.01, 1300); // turn end detected: backchannel starts
    expect(played.some((p) => BACKCHANNELS.includes(p))).toBe(true);
    await say(0.3, 400); // they carry on within the grace window
    expect(live.ends).toHaveLength(0);
    expect(live.voice.turn).toBe("listening");
    expect(fades.length).toBeGreaterThan(0);
  }, 15_000);

  it("talking over the interviewer fades it out (50 ms) and listens", async () => {
    await startInterview();
    audio.ms = 3000; // the next reply plays for a while
    await say(0.3, 1000);
    await say(0.01, 1800);
    expect(live.ends).toHaveLength(1);
    await wait(150);
    expect(live.voice.turn).toBe("speaking");
    fades.length = 0;
    await say(0.5, 400);
    expect(fades).toContain(50);
    expect(live.voice.turn).toBe("listening");
  }, 15_000);

  it("a failed send (same message, room ready again) waits for the candidate instead of listening", async () => {
    await startInterview();
    act(() => live.fail(true));
    await say(0.3, 1000);
    await say(0.01, 2000);
    await wait(200);
    expect(live.ends).toHaveLength(1);
    expect(played).toEqual(["First question here."]);
    expect(live.voice.turn).toBe("idle");
  }, 15_000);
});
