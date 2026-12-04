// @vitest-environment happy-dom
// Voice mode is a video call (phase 8B, spec section 2): two tiles, at most one status word under
// each, no instruction cards, no "I'm done" / "Start answering" / "Type instead" in the normal flow,
// captions off by default behind a CC toggle (the interviewer's current line only), one-button sound
// check, typing only when the mic is blocked, missing or lost (or a send failed), and a quiet Leave
// with a confirm. Nothing the candidate said is ever shown; no score words; no red. Fake data only.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FIXTURE_QUESTION } from "@/components/candidate/fixtures";
import { VoicePreview } from "@/components/candidate/preview-client";
import { VOICE_PREVIEW_STATES } from "@/components/candidate/preview-states";

const router = { push: vi.fn(), replace: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const FORBIDDEN = /\b(score|scores|scored|flag|flags|signal|signals|rubric|transcript|transcription|caption|captions|timer|countdown|seconds|minutes left|incorrect|wrong|error|failed)\b/i;
const RED = /\b(text|bg|border)-red-|#f00\b|#ff0000|rgb\(255,\s*0,\s*0\)/i;

let root: Root | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  sessionStorage.clear();
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host.remove();
  vi.unstubAllGlobals();
});

async function flush(ms = 0) {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

function render(node: React.ReactNode) {
  act(() => {
    root = createRoot(host);
    root.render(node);
  });
}

const buttons = () => [...host.querySelectorAll("button")].filter((b) => !b.closest("[aria-hidden=true]"));
const byText = (t: string) => buttons().find((b) => (b.textContent ?? "").includes(t));

const NORMAL = ["voice-speaking", "voice-captions", "voice-listening", "voice-thinking", "voice-nosignal", "voice-muted"] as const;
const tiles = () => [...host.querySelectorAll("[data-tile]")];
const statusWords = () => tiles().map((t) => t.querySelector("figure > p")?.textContent ?? "");

describe("voice states (dev preview fixtures)", () => {
  for (const state of VOICE_PREVIEW_STATES) {
    it(`${state}: calm, nothing said is shown, big enough targets`, async () => {
      render(<VoicePreview state={state} />);
      await flush();
      const text = host.textContent ?? "";
      expect(text).not.toMatch(FORBIDDEN);
      expect(host.innerHTML).not.toMatch(RED);
      // Every visible control is at least 44 px tall (min-h-11 = 44 px, min-h-12 = 48 px).
      for (const b of buttons()) expect(b.className, b.textContent ?? "").toMatch(/min-h-1[12]\b/);
      if (state !== "voice-unsupported") {
        // A call: two tiles, at most one word under each, no answer box.
        expect(tiles().map((t) => t.getAttribute("data-tile"))).toEqual(["interviewer", "you"]);
        for (const w of statusWords()) expect(w.trim().split(/\s+/).filter(Boolean).length, w).toBeLessThanOrEqual(2);
        expect(host.querySelector("textarea")).toBeNull();
        expect(host.querySelector("[aria-live]")).not.toBeNull();
      }
    });
  }

  for (const state of NORMAL) {
    it(`${state}: the normal flow has nothing to press but CC and Leave`, async () => {
      render(<VoicePreview state={state} />);
      await flush();
      const labels = buttons().map((b) => (b.textContent ?? "").trim());
      expect(labels).toEqual(["CC", "Leave", "Leave", "Stay"]); // Leave + the (closed) confirm dialog
      expect(byText("I'm done")).toBeUndefined();
      expect(byText("Start answering")).toBeUndefined();
      expect(byText("Type instead")).toBeUndefined();
    });
  }

  it("one status word: the interviewer speaks, then listens, then thinks; the candidate's tile only says something on mic trouble", async () => {
    const words: Record<string, string[]> = {};
    for (const s of ["voice-speaking", "voice-listening", "voice-thinking", "voice-muted", "voice-nosignal"] as const) {
      render(<VoicePreview state={s} />);
      await flush();
      words[s] = statusWords();
      act(() => root?.unmount());
      root = null;
    }
    expect(words).toEqual({
      "voice-speaking": ["Speaking", ""],
      "voice-listening": ["Listening", ""],
      "voice-thinking": ["Thinking", ""],
      "voice-muted": ["Listening", "Muted"],
      "voice-nosignal": ["Listening", "No sound"],
    });
  });

  it("captions are off by default; CC shows only the interviewer's current line", async () => {
    render(<VoicePreview state="voice-speaking" />);
    await flush();
    expect(host.querySelector("[data-caption]")).toBeNull();
    expect(host.textContent).not.toContain(FIXTURE_QUESTION.message);
    const cc = byText("CC")!;
    expect(cc.getAttribute("aria-pressed")).toBe("false");
    act(() => cc.click());
    await flush();
    expect(cc.getAttribute("aria-pressed")).toBe("true");
    const captions = host.querySelectorAll("[data-caption]");
    expect(captions).toHaveLength(1);
    const last = FIXTURE_QUESTION.message.split(/(?<=[.?!])\s+/).at(-1)!;
    expect(captions[0].textContent).toBe(last);
    act(() => cc.click());
    await flush();
    expect(host.querySelector("[data-caption]")).toBeNull();
  });

  it("the sound check is one screen with one button; it says the audio isn't saved and suggests headphones", async () => {
    render(<VoicePreview state="soundcheck" />);
    await flush();
    const text = host.textContent ?? "";
    expect(text).toMatch(/audio isn't saved/);
    expect(text).toMatch(/Headphones help/);
    expect(buttons().map((b) => (b.textContent ?? "").trim())).toEqual(["Start"]);
    expect(byText("Start")!.disabled).toBe(false);
    expect(byText("Type instead")).toBeUndefined();
    render(<VoicePreview state="soundcheck-ready" />);
    await flush();
    expect(byText("Starting")!.disabled).toBe(true);
    expect(statusWords()[0]).toBe("Speaking"); // the test line plays in the interviewer's tile
  });

  it("mic denied: a calm explanation, typing becomes the main path, the mic can be retried", async () => {
    render(<VoicePreview state="soundcheck-denied" />);
    await flush();
    expect(host.textContent).toContain("site settings");
    expect(byText("Type my answers instead")!.className).toMatch(/bg-ink/);
    expect(byText("Try again")).toBeDefined();
    expect(statusWords()[1]).toBe("Mic off");
  });

  it("a failed send: 'Send again', with typing as the way out", async () => {
    render(<VoicePreview state="voice-failed" />);
    await flush();
    expect(byText("Send again")!.className).toMatch(/bg-ink/);
    expect(byText("Type instead")).toBeDefined();
  });

  it("Leave asks first; Stay keeps the call", async () => {
    const left = vi.fn(async () => true);
    const { InterviewRoomView } = await import("@/components/candidate/room-view");
    render(
      <InterviewRoomView
        phase="ready"
        message={FIXTURE_QUESTION.message}
        progress={FIXTURE_QUESTION.progress}
        text=""
        notice={null}
        onTextChange={() => {}}
        onSubmit={() => {}}
        onLeave={left}
        voice={{ mode: "voice", supported: true, turn: "listening", playing: false, mic: "ready", notice: null, caption: "", captionsForced: false, onTypeInstead() {}, onListen() {}, onResend() {} }}
      />,
    );
    await flush();
    const dialog = host.querySelector("dialog")!;
    expect(dialog.open).toBe(false);
    act(() => buttons().find((b) => b.hasAttribute("data-leave"))!.click());
    expect(dialog.open).toBe(true);
    expect(dialog.textContent).toContain("Leave the interview?");
    act(() => [...dialog.querySelectorAll("button")].find((b) => b.textContent === "Stay")!.click());
    expect(dialog.open).toBe(false);
    expect(left).not.toHaveBeenCalled();
    act(() => buttons().find((b) => b.hasAttribute("data-leave"))!.click());
    await act(async () => [...dialog.querySelectorAll("button")].find((b) => b.textContent === "Leave")!.click());
    expect(left).toHaveBeenCalledTimes(1);
  });
});

describe("live room with voice support", () => {
  const turn = { ...FIXTURE_QUESTION, progress: { current: 0, total: 8 } };

  function stubVoiceSupport() {
    vi.stubGlobal("MediaRecorder", class {});
    vi.stubGlobal("AudioContext", class {});
    Object.defineProperty(navigator, "mediaDevices", { value: { getUserMedia: vi.fn() }, configurable: true });
  }

  it("opens on the call's sound check: one Start button, no answer box, no typing offer", async () => {
    stubVoiceSupport();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ interview: turn }), { status: 200 })));
    const { InterviewRoom } = await import("@/app/interview/interview-room");
    render(<InterviewRoom />);
    await flush(20);
    expect(host.querySelector("[data-sound-check]")).not.toBeNull();
    expect(byText("Start")).toBeDefined();
    expect(byText("Type instead")).toBeUndefined();
    expect(host.querySelector("textarea")).toBeNull();
  });

  it("typing mode is the unchanged phase 6 flow (JSON to the text route); Leave ends the interview after a confirm", async () => {
    stubVoiceSupport();
    sessionStorage.setItem(`interview-mode:${turn.interviewId}`, "text");
    const calls: { url: string; init?: RequestInit }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, init });
        if (url === "/api/interviews/current") return new Response(JSON.stringify({ interview: turn }), { status: 200 });
        if (url.endsWith("/answer")) return new Response(JSON.stringify({ ...turn, message: "Next one." }), { status: 200 });
        if (url.endsWith("/leave")) return new Response(JSON.stringify({ ...turn, status: "abandoned", done: true }), { status: 200 });
        return new Response("{}", { status: 404 });
      }),
    );
    const { InterviewRoom } = await import("@/app/interview/interview-room");
    render(<InterviewRoom />);
    await flush(20);
    const box = host.querySelector("textarea")!;
    expect(box).not.toBeNull();
    expect(byText("Answer out loud")).toBeDefined(); // voice stays one click away

    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    act(() => {
      setter.call(box, "I would add an index and check the plan.");
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => byText("Send")!.click());
    await flush(10);
    const posts = calls.filter((c) => c.init?.method === "POST");
    expect(posts).toHaveLength(1);
    expect(posts[0].url).toBe(`/api/interviews/${turn.interviewId}/answer`);
    expect(JSON.parse(String(posts[0].init!.body)).text).toBe("I would add an index and check the plan.");
    expect(calls.some((c) => c.url.includes("answer-audio"))).toBe(false);

    await flush(900);
    act(() => buttons().find((b) => b.hasAttribute("data-leave"))!.click());
    const dialog = host.querySelector("dialog")!;
    await act(async () => [...dialog.querySelectorAll("button")].find((b) => b.textContent === "Leave")!.click());
    await flush(10);
    expect(calls.some((c) => c.url === `/api/interviews/${turn.interviewId}/leave` && c.init?.method === "POST")).toBe(true);
    expect(host.textContent).toContain("This session has ended");
  });

  it("a remembered typing choice survives a reload", async () => {
    stubVoiceSupport();
    sessionStorage.setItem(`interview-mode:${turn.interviewId}`, "text");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ interview: turn }), { status: 200 })));
    const { InterviewRoom } = await import("@/app/interview/interview-room");
    render(<InterviewRoom />);
    await flush(20);
    expect(host.querySelector("textarea")).not.toBeNull();
    expect(host.querySelector("[data-sound-check]")).toBeNull();
  });
});
