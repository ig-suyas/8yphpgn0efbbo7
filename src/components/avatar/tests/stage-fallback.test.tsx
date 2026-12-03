// @vitest-environment happy-dom
// The stage in a real DOM: without WebGL (or with the flag off) it renders the orb silently, never a
// canvas, and never loads the avatar module. With WebGL it mounts the (mocked) avatar and falls back
// to the orb when the avatar reports a failure or throws while rendering.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const avatarModule = vi.hoisted(() => ({ loaded: 0, mode: "ok" as "ok" | "fail" | "throw" }));
vi.mock("@/components/avatar/avatar-canvas", () => {
  avatarModule.loaded += 1;
  return {
    default: function MockAvatar({ onFail, onReady }: { onFail: (e: unknown) => void; onReady?: () => void }) {
      if (avatarModule.mode === "throw") throw new Error("boom");
      setTimeout(() => (avatarModule.mode === "fail" ? onFail(new Error("lost")) : onReady?.()), 0);
      return <canvas data-testid="mock-avatar" aria-hidden />;
    },
  };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  avatarModule.loaded = 0;
  avatarModule.mode = "ok";
  vi.resetModules();
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function render(el: React.ReactElement) {
  await act(async () => {
    root = createRoot(host);
    root.render(el);
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 30));
  });
}

const stage = () => host.querySelector("[role=img]") as HTMLElement;

function stubWebGL(available: boolean) {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(((kind: string) =>
    available && kind.startsWith("webgl") ? ({ getExtension: () => null } as unknown as RenderingContext) : null) as HTMLCanvasElement["getContext"]);
}

describe("InterviewerStage fallback", () => {
  it("WebGL unavailable: the orb, no canvas, and the avatar module is never loaded", async () => {
    stubWebGL(false);
    const { InterviewerStage } = await import("@/components/candidate/interviewer-stage");
    await render(<InterviewerStage avatar state="speaking" speechText="Hello there." />);
    expect(stage().getAttribute("data-renderer")).toBe("orb");
    expect(stage().getAttribute("aria-label")).toBe("AI interviewer, speaking");
    expect(host.querySelector("canvas")).toBeNull();
    expect(avatarModule.loaded).toBe(0);
  });

  it("flag off (the default): the orb, even with WebGL", async () => {
    stubWebGL(true);
    vi.stubEnv("NEXT_PUBLIC_INTERVIEWER_AVATAR", "off");
    const { InterviewerStage } = await import("@/components/candidate/interviewer-stage");
    await render(<InterviewerStage state="idle" />);
    expect(stage().getAttribute("data-renderer")).toBe("orb");
    expect(avatarModule.loaded).toBe(0);
  });

  it("flag on with WebGL: the avatar canvas, decorative, with one accessible name on the stage", async () => {
    stubWebGL(true);
    vi.stubEnv("NEXT_PUBLIC_INTERVIEWER_AVATAR", "on");
    const { InterviewerStage } = await import("@/components/candidate/interviewer-stage");
    await render(<InterviewerStage state="listening" />);
    expect(stage().getAttribute("data-renderer")).toBe("avatar");
    expect(stage().getAttribute("aria-label")).toBe("AI interviewer, listening");
    const canvas = host.querySelector("[data-testid=mock-avatar]");
    expect(canvas).not.toBeNull();
    expect(canvas?.closest("[aria-hidden=true]")).not.toBeNull();
    expect(host.textContent).toBe("");
  });

  it("falls back to the orb silently when the avatar reports a failure", async () => {
    stubWebGL(true);
    avatarModule.mode = "fail";
    const { InterviewerStage } = await import("@/components/candidate/interviewer-stage");
    await render(<InterviewerStage avatar state="idle" />);
    expect(stage().getAttribute("data-renderer")).toBe("orb");
    expect(host.querySelector("canvas")).toBeNull();
  });

  it("falls back to the orb when the avatar throws while rendering", async () => {
    stubWebGL(true);
    avatarModule.mode = "throw";
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { InterviewerStage } = await import("@/components/candidate/interviewer-stage");
    await render(<InterviewerStage avatar state="thinking" />);
    expect(stage().getAttribute("data-renderer")).toBe("orb");
  });
});
