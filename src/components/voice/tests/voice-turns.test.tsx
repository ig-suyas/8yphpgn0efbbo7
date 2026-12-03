// @vitest-environment happy-dom
// The voice controller across turns, with the browser adapters (Web Audio, mic, clips, Kokoro,
// speechSynthesis) mocked: after an answer is sent, the next interviewer message is spoken and the
// mic opens again; a failed send (the room ready again with the same message) waits for the candidate.
import { act, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLevelStore } from "../logic/level";
import type { MicEvent } from "../logic/mic";
import { useVoiceRoom, type AudioAnswer, type VoiceRoom } from "../use-voice-room";

const played: string[] = [];

vi.mock("../browser/audio-engine", () => ({
  AudioEngine: class {
    output = createLevelStore(Number.NaN);
    unlock() {
      return {} as AudioContext;
    }
    play(buffer: { sentence: string }) {
      played.push(buffer.sentence);
      return Promise.resolve();
    }
    stop() {}
    close() {}
  },
}));
vi.mock("../browser/mic-input", () => ({
  browserSupportsVoice: () => true,
  MicInput: class {
    open = false;
    constructor(private readonly onEvent: (e: MicEvent) => void) {}
    async start() {
      this.open = true;
      this.onEvent({ type: "granted" });
      return true;
    }
    level() {
      return 0;
    }
    startRecording() {
      return true;
    }
    async stopRecording() {
      return { blob: new Blob(["fake"], { type: "audio/webm" }), durationMs: 2000 };
    }
    discardRecording() {}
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
    synth: async (sentence: string) => ({ sentence }),
    dispose() {},
  }),
}));
vi.mock("../browser/synth", () => ({
  createSynthSource: () => ({ available: () => false, speak: async () => {} }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const MESSAGES = ["First question here.", "Second question here.", "Third question here."];

let root: Root | null = null;
let host: HTMLDivElement;
/** What the harness exposes to the tests (filled in by an effect after each render). */
const live = {} as { voice: VoiceRoom; room: { answer(fail: boolean): void; answers: AudioAnswer[] } };

function Harness() {
  const [i, setI] = useState(0);
  const [turnKey, setTurnKey] = useState(1);
  const [ready, setReady] = useState(true);
  const [answers] = useState<AudioAnswer[]>([]);
  const [fail, setFail] = useState(false);
  const voice = useVoiceRoom({
    interviewId: "test-voice-turns",
    message: MESSAGES[i],
    turnKey,
    ready,
    onAnswer: (a) => {
      answers.push(a);
      setReady(false);
      setTimeout(() => {
        if (!fail) {
          setI((n) => n + 1);
          setTurnKey((k) => k + 1);
        }
        setReady(true);
      }, 50);
    },
  });
  useEffect(() => {
    live.voice = voice;
    live.room = { answer: setFail, answers };
  }, [voice, answers]);
  return null;
}

async function flush(ms = 0) {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

beforeEach(() => {
  played.length = 0;
  sessionStorage.clear();
  host = document.createElement("div");
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host);
    root.render(<Harness />);
  });
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host.remove();
});

/** Let the fake send (50 ms) and the effects and timers it triggers run in separate renders, like a real network. */
async function settle() {
  for (let i = 0; i < 5; i++) await flush(30);
}

async function startInterview() {
  await flush();
  expect(live.voice.mode).toBe("voice");
  act(() => live.voice.start());
  // act() runs effects at its end: the speak timer is scheduled after the first flush.
  await flush(20);
  await flush(20);
}

describe("voice turns", () => {
  it("speaks the message, then listens", async () => {
    await startInterview();
    expect(played).toEqual(["First question here."]);
    expect(live.voice.turn).toBe("listening");
  });

  it("after a sent answer, the next message is spoken and the mic opens again", async () => {
    await startInterview();
    act(() => live.voice.done());
    await settle();
    expect(live.room.answers).toHaveLength(1);
    expect(played).toEqual(["First question here.", "Second question here."]);
    expect(live.voice.turn).toBe("listening");

    act(() => live.voice.done());
    await settle();
    expect(played.at(-1)).toBe("Third question here.");
    expect(live.voice.turn).toBe("listening");
  });

  it("a failed send (same message, room ready again) waits for the candidate instead of listening", async () => {
    await startInterview();
    act(() => live.room.answer(true));
    await flush();
    act(() => live.voice.done());
    await settle();
    expect(live.room.answers).toHaveLength(1);
    expect(played).toEqual(["First question here."]);
    expect(live.voice.turn).toBe("idle");
  });
});
