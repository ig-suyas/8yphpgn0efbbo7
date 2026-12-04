// @vitest-environment happy-dom
// The optional self-view camera (phase 3B): off by default, turned on by the candidate in the sound check
// or the call, mirrored, muted and inline; denied / missing / busy / unplugged / revoked all fall back to
// the person icon while the interview carries on; every track stops on turn off, unmount and page hide.
// Privacy by design: the camera code has no recording, capture, canvas or network code at all.
// Also: the caption is one line below the tiles and fades after a few seconds. Fake devices only.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VoicePreview } from "@/components/candidate/preview-client";
import { CAMERA_COPY, cameraErrorStatus } from "@/components/voice/browser/camera";
import { CallView, captionHoldMs, type CallViewProps } from "@/components/voice/call-view";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class FakeTrack extends EventTarget {
  readyState: "live" | "ended" = "live";
  kind = "video";
  stopped = false;
  stop() {
    this.stopped = true;
    this.readyState = "ended";
  }
  /** What the browser does when the device is unplugged or access is revoked. */
  unplug() {
    this.readyState = "ended";
    this.dispatchEvent(new Event("ended"));
  }
}
// A real (happy-dom) MediaStream, so the <video> accepts it, with fake tracks.
class FakeStream extends (globalThis.MediaStream as unknown as { new (): object }) {
  constructor(readonly tracks: FakeTrack[] = [new FakeTrack()]) {
    super();
  }
  getTracks() {
    return this.tracks;
  }
  getVideoTracks() {
    return this.tracks;
  }
}
class FakePermission extends EventTarget {
  state: PermissionState = "granted";
}

let root: Root | null = null;
let host: HTMLDivElement;
let streams: FakeStream[];
let gum: ReturnType<typeof vi.fn>;
let permission: FakePermission;
let devices: EventTarget;

function installDevices(impl?: () => Promise<unknown>) {
  streams = [];
  gum = vi.fn(
    impl ??
      (async () => {
        const s = new FakeStream();
        streams.push(s);
        return s;
      }),
  );
  devices = Object.assign(new EventTarget(), { getUserMedia: gum });
  permission = new FakePermission();
  Object.defineProperty(navigator, "mediaDevices", { value: devices, configurable: true });
  Object.defineProperty(navigator, "permissions", { value: { query: async () => permission }, configurable: true });
}

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  installDevices();
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host.remove();
  vi.useRealTimers();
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

const button = (name: string | RegExp) =>
  [...host.querySelectorAll("button")].find((b) => (typeof name === "string" ? (b.getAttribute("aria-label") ?? b.textContent ?? "").includes(name) : name.test(b.textContent ?? "")));
const video = () => host.querySelector<HTMLVideoElement>("video[data-self-view]");
const youTile = () => host.querySelector('[data-tile="you"]')!;
const call = () => host.querySelector("[data-call]")!;

describe("camera in the sound check", () => {
  it("is off by default and asks for nothing until the candidate turns it on", async () => {
    render(<VoicePreview state="soundcheck" />);
    await flush();
    expect(gum).not.toHaveBeenCalled();
    expect(video()).toBeNull();
    expect(call().getAttribute("data-camera")).toBe("off");
    expect(host.textContent).toContain(CAMERA_COPY.privacy);
    expect(button(/Turn on camera/)?.getAttribute("aria-pressed")).toBe("false");
  });

  it("turns on: video only, mirrored, muted, inline, the stream only on the self-view element", async () => {
    render(<VoicePreview state="soundcheck" />);
    await act(async () => button(/Turn on camera/)!.click());
    await flush();
    expect(gum).toHaveBeenCalledTimes(1);
    const constraints = gum.mock.calls[0][0] as MediaStreamConstraints;
    expect(constraints.audio).toBe(false);
    expect(constraints.video).toBeTruthy();
    const v = video()!;
    expect(v).not.toBeNull();
    expect(youTile().contains(v)).toBe(true);
    expect(v.hasAttribute("playsinline")).toBe(true);
    expect(v.muted).toBe(true);
    expect(v.className).toContain("-scale-x-100");
    expect((v as unknown as { srcObject: unknown }).srcObject).toBe(streams[0]);
    expect(call().getAttribute("data-camera")).toBe("on");
    expect(button(/Turn off camera/)?.getAttribute("aria-pressed")).toBe("true");
  });

  it("turns off: every track stops and the person icon comes back", async () => {
    render(<VoicePreview state="soundcheck" />);
    await act(async () => button(/Turn on camera/)!.click());
    await flush();
    await act(async () => button(/Turn off camera/)!.click());
    await flush();
    expect(streams[0].tracks.every((t) => t.stopped)).toBe(true);
    expect(video()).toBeNull();
    expect(youTile().querySelector("svg")).not.toBeNull();
  });

  for (const [name, status] of [
    ["NotAllowedError", "denied"],
    ["NotFoundError", "unavailable"],
    ["NotReadableError", "busy"],
  ] as const) {
    it(`${name}: a calm line, the person icon, and Start still works`, async () => {
      installDevices(async () => {
        throw Object.assign(new Error("x"), { name });
      });
      render(<VoicePreview state="soundcheck" />);
      await act(async () => button(/Turn on camera/)!.click());
      await flush();
      expect(cameraErrorStatus({ name })).toBe(status);
      expect(call().getAttribute("data-camera")).toBe(status);
      expect(host.textContent).toContain(CAMERA_COPY[status]);
      expect(video()).toBeNull();
      expect(button(/^Start/)).toBeTruthy();
      expect(host.innerHTML).not.toMatch(/\b(text|bg|border)-red-/);
    });
  }

  it("throws away a camera that arrives after it was turned off", async () => {
    let resolve!: (s: FakeStream) => void;
    installDevices(() => new Promise((r) => (resolve = r)));
    render(<VoicePreview state="soundcheck" />);
    await act(async () => button(/Turn on camera/)!.click());
    await act(async () => button(/Turning on camera/)!.click());
    const late = new FakeStream();
    await act(async () => resolve(late));
    await flush();
    expect(late.tracks[0].stopped).toBe(true);
    expect(video()).toBeNull();
    expect(call().getAttribute("data-camera")).toBe("off");
  });
});

describe("camera during the call", () => {
  async function inCallWithCamera() {
    render(<VoicePreview state="voice-listening" />);
    const toggle = button("Camera")!;
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(toggle.getAttribute("title")).toBe(CAMERA_COPY.privacy);
    await act(async () => toggle.click());
    await flush();
    expect(video()).not.toBeNull();
    return streams[0];
  }

  it("can be turned on and off from the bottom bar", async () => {
    const s = await inCallWithCamera();
    expect(button("Camera")!.getAttribute("aria-pressed")).toBe("true");
    await act(async () => button("Camera")!.click());
    expect(s.tracks[0].stopped).toBe(true);
    expect(video()).toBeNull();
  });

  it("unplugged mid-interview: back to the icon, 'Camera off', no error screen", async () => {
    const s = await inCallWithCamera();
    await act(async () => s.tracks[0].unplug());
    expect(video()).toBeNull();
    expect(call().getAttribute("data-camera")).toBe("lost");
    expect(youTile().querySelector("figure > p")?.textContent).toBe("Camera off");
    expect(host.querySelector("[data-tile=interviewer]")).not.toBeNull();
    expect(button("Leave")).toBeTruthy();
  });

  it("a device change that ended the track is noticed too", async () => {
    const s = await inCallWithCamera();
    s.tracks[0].readyState = "ended";
    await act(async () => devices.dispatchEvent(new Event("devicechange")));
    expect(video()).toBeNull();
    expect(call().getAttribute("data-camera")).toBe("lost");
  });

  it("permission revoked in the browser: tracks stop", async () => {
    const s = await inCallWithCamera();
    permission.state = "denied";
    await act(async () => permission.dispatchEvent(new Event("change")));
    expect(s.tracks[0].stopped).toBe(true);
    expect(call().getAttribute("data-camera")).toBe("denied");
  });

  it("page hide and unmount (Leave, end screen) stop every track", async () => {
    const s = await inCallWithCamera();
    await act(async () => window.dispatchEvent(new Event("pagehide")));
    expect(s.tracks[0].stopped).toBe(true);
    await act(async () => button("Camera")!.click());
    await flush();
    const again = streams[1];
    expect(again.tracks[0].stopped).toBe(false);
    act(() => root?.unmount());
    root = null;
    expect(again.tracks[0].stopped).toBe(true);
  });
});

describe("privacy by design (source check)", () => {
  const read = (f: string) => readFileSync(join(process.cwd(), "src/components/voice", f), "utf8");
  const files = ["browser/camera.ts", "use-self-view.ts", "call-view.tsx"];
  it("the camera code has no recording, frame capture, canvas or network code", () => {
    const banned = /MediaRecorder|captureStream|ImageCapture|grabFrame|takePhoto|getImageData|drawImage|toDataURL|toBlob|OffscreenCanvas|<canvas|createElement\(["']canvas|requestVideoFrameCallback|VideoFrame|fetch\(|XMLHttpRequest|WebSocket|sendBeacon|RTCPeerConnection|EventSource|postMessage/;
    for (const f of files) expect(read(f), f).not.toMatch(banned);
  });
  it("the camera code imports nothing that could send data", () => {
    for (const f of ["browser/camera.ts", "use-self-view.ts"]) {
      const imports = [...read(f).matchAll(/from "([^"]+)"/g)].map((m) => m[1]);
      expect(imports.every((i) => i === "react" || i.startsWith("./browser/camera")), `${f}: ${imports.join(", ")}`).toBe(true);
    }
  });
});

describe("captions: one line below the tiles, fading after a few seconds", () => {
  const props = (over: Partial<CallViewProps> = {}): CallViewProps => ({
    stage: "speaking",
    speechText: "Tell me about a time you fixed a slow page.",
    mic: "ready",
    progressText: "Question 2 of 8",
    caption: "Tell me about a time you fixed a slow page.",
    captionsForced: false,
    notice: null,
    onTypeInstead: () => {},
    onListen: () => {},
    onResend: () => {},
    defaultCaptions: true,
    ...over,
  });

  it("shows the current sentence, then fades it", async () => {
    vi.useFakeTimers();
    render(<CallView {...props()} />);
    const cap = () => host.querySelector("[data-caption]")!;
    expect(cap().textContent).toBe("Tell me about a time you fixed a slow page.");
    expect(cap().getAttribute("data-faded")).toBe("false");
    // Below the tiles, never inside them.
    expect(host.querySelector("[data-tile]")!.contains(cap())).toBe(false);
    await act(async () => vi.advanceTimersByTime(captionHoldMs(cap().textContent!) + 10));
    expect(cap().getAttribute("data-faded")).toBe("true");
    expect(cap().className).toContain("motion-reduce:transition-none");
  });

  it("a new sentence shows again; forced captions (a line that could not be voiced) never fade", async () => {
    vi.useFakeTimers();
    render(<CallView {...props()} />);
    await act(async () => vi.advanceTimersByTime(20_000));
    act(() => root!.render(<CallView {...props({ caption: "What did you measure first?" })} />));
    expect(host.querySelector("[data-caption]")!.getAttribute("data-faded")).toBe("false");
    act(() => root!.render(<CallView {...props({ caption: "What did you measure first?", captionsForced: true })} />));
    await act(async () => vi.advanceTimersByTime(60_000));
    expect(host.querySelector("[data-caption]")!.getAttribute("data-faded")).toBe("false");
  });

  it("holds a few seconds, longer for long sentences, never forever", () => {
    expect(captionHoldMs("Hi.")).toBe(4000);
    expect(captionHoldMs("word ".repeat(20))).toBe(8400);
    expect(captionHoldMs("word ".repeat(100))).toBe(12_000);
  });
});
