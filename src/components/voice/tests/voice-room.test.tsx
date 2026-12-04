// @vitest-environment happy-dom
// Voice mode in the room: every voice state shows no text of what the candidate said, no score /
// flag / signal / rubric words, no red, keeps "Type instead" visible, and announces state changes.
// With voice support, the live room opens on the sound check, and "Type instead" gives exactly the
// typing flow of phase 6 (same JSON POST to the text route). Fake data only.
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

describe("voice states (dev preview fixtures)", () => {
  for (const state of VOICE_PREVIEW_STATES) {
    it(`${state}: calm, nothing said is shown, typing always available`, async () => {
      render(<VoicePreview state={state} />);
      await flush();
      const text = host.textContent ?? "";
      expect(text).not.toMatch(FORBIDDEN);
      expect(host.innerHTML).not.toMatch(RED);
      // Typing is always one click away (or already on screen).
      expect(buttons().some((b) => /^Type (instead|my answers instead)$/.test((b.textContent ?? "").trim())) || !!host.querySelector("textarea")).toBe(true);
      // Every visible control is at least 44 px tall (min-h-11 = 44 px, min-h-12 = 48 px).
      for (const b of buttons()) expect(b.className, b.textContent ?? "").toMatch(/min-h-1[12]\b/);
      if (state.startsWith("voice-") && state !== "voice-unsupported") {
        // No answer box in voice mode, and nothing that could echo speech.
        expect(host.querySelector("textarea")).toBeNull();
        expect(host.querySelector("[aria-live]")).not.toBeNull();
        // No dead controls: the dock never shows a disabled button.
        expect([...host.querySelectorAll("[data-voice-dock] button")].filter((b) => (b as HTMLButtonElement).disabled)).toHaveLength(0);
      }
    });
  }

  it("listening shows only 'Listening' and a level indicator; there is no I'm done", async () => {
    render(<VoicePreview state="voice-listening" />);
    await flush();
    const dock = host.querySelector("[data-voice-dock]")!;
    expect(dock.getAttribute("data-turn")).toBe("listening");
    expect(dock.textContent).toContain("Listening");
    expect(dock.querySelector('[role="img"][aria-label="Microphone level"]')).not.toBeNull();
    // The interviewer notices the end of the answer; there is nothing to press.
    expect(byText("I'm done")).toBeUndefined();
    expect(byText("Start answering")).toBeUndefined();
    // The interviewer's current message stays on screen as text.
    expect(host.textContent).toContain(FIXTURE_QUESTION.message);
  });

  it("while thinking: 'Got it' and the dots, exactly like typing mode", async () => {
    render(<VoicePreview state="voice-thinking" />);
    await flush();
    expect(host.querySelector("[data-voice-dock]")!.textContent).toContain("Got it.");
    expect(byText("I'm done")).toBeUndefined();
  });

  it("the sound check explains the mic, the audio is not saved, and typing is offered", async () => {
    render(<VoicePreview state="soundcheck" />);
    await flush();
    const text = host.textContent ?? "";
    expect(text).toContain("Check your sound");
    expect(text).toMatch(/audio itself is not saved/);
    expect(text).toContain("Allow microphone");
    // One voice only: no "basic voice" choice, and Start never waits for the model download.
    expect(byText("Continue with basic voice")).toBeUndefined();
    expect(byText("Start the interview")!.disabled).toBe(false);
    render(<VoicePreview state="soundcheck-ready" />);
  });

  it("mic denied: a calm explanation of how to re-enable it, and a way to type", async () => {
    render(<VoicePreview state="soundcheck-denied" />);
    await flush();
    expect(host.textContent).toContain("site settings");
    // Typing becomes the main path; the mic can still be retried.
    expect(byText("Type my answers instead")!.className).toMatch(/bg-ink/);
    expect(byText("Start the interview")).toBeUndefined();
    expect(byText("Try again")).toBeDefined();
  });
});

describe("live room with voice support", () => {
  const turn = { ...FIXTURE_QUESTION, progress: { current: 0, total: 8 } };

  function stubVoiceSupport() {
    vi.stubGlobal("MediaRecorder", class {});
    vi.stubGlobal("AudioContext", class {});
    Object.defineProperty(navigator, "mediaDevices", { value: { getUserMedia: vi.fn() }, configurable: true });
  }

  it("opens on the sound check; 'Type instead' gives the unchanged typing flow (JSON to the text route)", async () => {
    stubVoiceSupport();
    const calls: { url: string; init?: RequestInit }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, init });
        if (url === "/api/interviews/current") return new Response(JSON.stringify({ interview: turn }), { status: 200 });
        if (url.endsWith("/answer")) return new Response(JSON.stringify({ ...turn, message: "Next one." }), { status: 200 });
        return new Response("{}", { status: 404 });
      }),
    );
    const { InterviewRoom } = await import("@/app/interview/interview-room");
    render(<InterviewRoom />);
    await flush(20);
    expect(host.textContent).toContain("Check your sound");
    expect(host.querySelector("textarea")).toBeNull();

    act(() => byText("Type instead")!.click());
    await flush();
    const box = host.querySelector("textarea")!;
    expect(box).not.toBeNull();
    expect(byText("Answer out loud")).toBeDefined(); // voice stays one click away
    expect(sessionStorage.getItem(`interview-mode:${turn.interviewId}`)).toBe("text");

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
  });

  it("a remembered typing choice survives a reload", async () => {
    stubVoiceSupport();
    sessionStorage.setItem(`interview-mode:${turn.interviewId}`, "text");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ interview: turn }), { status: 200 })));
    const { InterviewRoom } = await import("@/app/interview/interview-room");
    render(<InterviewRoom />);
    await flush(20);
    expect(host.querySelector("textarea")).not.toBeNull();
    expect(host.textContent).not.toContain("Check your sound");
  });
});
