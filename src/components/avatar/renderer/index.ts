// The avatar renderer: one WebGL renderer, one scene, one requestAnimationFrame loop.
// - Pixel ratio capped at 1.5 on phones/coarse pointers and 2 elsewhere.
// - The loop stops while the tab is hidden or the stage is off-screen (or has no size).
// - dispose() frees every geometry, material, texture and the renderer itself.
// Everything about *what* pose to show lives in ../logic (pure, unit-tested); this file only draws.
import { Color, DirectionalLight, HemisphereLight, PerspectiveCamera, Scene, SRGBColorSpace, WebGLRenderer } from "three";
import { resolveAvatarConfig, type AvatarConfig } from "../config";
import { reducedMotionPose, targetPose } from "../logic/pose";
import { smoothPose, smoothTo } from "../logic/smoothing";
import { buildSpeechTimeline, EMPTY_TIMELINE, gestureAt, mouthTarget, type SpeechTimeline } from "../logic/speech";
import { createBlinkScheduler, createSaccadeScheduler } from "../logic/timing";
import type { AvatarDebug, InterviewerState, Pose } from "../logic/types";

export type { AvatarDebug } from "../logic/types";
import { applyPose, buildCharacter, createPalette, disposeTree, type FrameExtras, type Rig } from "./character";
import type { LoadedModel } from "./model";

export type Framing = "bust" | "portrait";

export interface AvatarInput {
  state: InterviewerState;
  audioLevel?: number;
  speechText?: string;
  reducedMotion: boolean;
  /** Dev preview: freeze time and force parts of the pose for screenshots. */
  debug?: AvatarDebug;
}


export interface AvatarOptions {
  framing: Framing;
  config?: Partial<AvatarConfig>;
  /** An already loaded model file (optional); the coded avatar is used when absent. */
  model?: LoadedModel | null;
  onReady?: () => void;
  onError?: (e: unknown) => void;
}

export interface AvatarHandle {
  setInput(input: AvatarInput): void;
  dispose(): void;
}

/** Camera framing: head to mid-chest ("bust", the stage) or head and shoulders ("portrait", the phone bubble). */
const FRAMES: Record<Framing, { center: number; height: number; camY: number }> = {
  bust: { center: 0.5, height: 5.0, camY: 1.0 },
  portrait: { center: 1.42, height: 2.45, camY: 1.75 },
};
const CAMERA_Z = 16;

function pixelRatioCap(): number {
  const coarse = window.matchMedia?.("(pointer: coarse)").matches;
  return coarse || window.innerWidth < 768 ? 1.5 : 2;
}

export function createAvatarRenderer(container: HTMLElement, options: AvatarOptions): AvatarHandle {
  const renderer = new WebGLRenderer({ antialias: true, alpha: true, powerPreference: "low-power" });
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.setClearColor(0x000000, 0);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, pixelRatioCap()));
  const canvas = renderer.domElement;
  canvas.setAttribute("aria-hidden", "true");
  canvas.style.display = "block";
  canvas.style.width = "100%";
  canvas.style.height = "100%";
  container.appendChild(canvas);

  const scene = new Scene();
  const hemi = new HemisphereLight(new Color("#fffaf3"), new Color("#c9d6ca"), 2.1);
  const key = new DirectionalLight(new Color("#fff4ea"), 1.9);
  key.position.set(-3, 5, 7);
  const rim = new DirectionalLight(new Color("#dce5dc"), 0.9);
  rim.position.set(3, 2, -8);
  scene.add(hemi, key, rim);

  const palette = createPalette();
  const model = options.model ?? null;
  let apply: (pose: Pose, x: FrameExtras) => void;
  if (model) {
    scene.add(model.root);
    apply = model.apply;
  } else {
    const rig: Rig = buildCharacter(resolveAvatarConfig(options.config), palette);
    scene.add(rig.root);
    apply = (p, x) => applyPose(rig, p, x);
  }

  const frame = model
    ? { center: model.frame.center, height: model.frame.height, camY: model.frame.center + model.frame.height * 0.1 }
    : FRAMES[options.framing];
  const camera = new PerspectiveCamera(20, 1, 8, 30);
  camera.position.set(0, frame.camY, CAMERA_Z);
  camera.lookAt(0, frame.center, 0);
  const fitCamera = (w: number, h: number) => {
    camera.aspect = w / h;
    // Keep the framed height whatever the aspect; wider boxes just show more room at the sides.
    const height = frame.height * Math.max(1, (h / w) * 0.9);
    camera.fov = (2 * Math.atan(height / 2 / CAMERA_Z) * 180) / Math.PI;
    camera.updateProjectionMatrix();
  };

  // ------------------------------------------------------------------ state
  let input: AvatarInput = { state: "idle", reducedMotion: false };
  let timeline: SpeechTimeline = EMPTY_TIMELINE;
  let timelineText = "";
  let speakingSince = 0;
  let pose: Pose = targetPose({ state: "idle", t: 0 });
  let mouth = 0;
  let breathPhase = 0;
  const blink = createBlinkScheduler();
  const saccade = createSaccadeScheduler();
  const start = performance.now();

  // ------------------------------------------------------------------ loop control
  let raf = 0;
  let last = 0;
  let lastDraw = 0;
  let width = 0;
  let height = 0;
  let onScreen = true;
  let disposed = false;
  let readySent = false;

  const shouldRun = () => !disposed && onScreen && !document.hidden && width > 0 && height > 0;

  const step = (now: number) => {
    raf = 0;
    if (!shouldRun()) return;
    raf = requestAnimationFrame(step);
    // Reduced motion: the pose is static apart from a slow breath, so 20 fps is plenty.
    if (input.reducedMotion && now - lastDraw < 50) return;
    const dt = (now - last) / 1000;
    last = now;
    lastDraw = now;
    try {
      update(now, dt);
      renderer.render(scene, camera);
      if (!readySent) {
        readySent = true;
        options.onReady?.();
      }
    } catch (e) {
      fail(e);
    }
  };

  const sync = () => {
    if (shouldRun()) {
      if (!raf) {
        last = performance.now();
        raf = requestAnimationFrame(step);
      }
    } else if (raf) {
      cancelAnimationFrame(raf);
      raf = 0;
    }
  };

  function update(now: number, dt: number) {
    const d = input.debug;
    const t = d?.t ?? (now - start) / 1000;
    const elapsedMs = d?.t !== undefined ? d.t * 1000 : now - speakingSince;
    const mouthInput = { state: input.state, audioLevel: input.audioLevel, timeline, elapsedMs, reducedMotion: input.reducedMotion };
    const gesture = d?.gesture ?? gestureAt(mouthInput);
    const target = input.reducedMotion
      ? reducedMotionPose(d?.expression)
      : targetPose({ state: input.state, t, gesture, expression: d?.expression });
    const frozen = d?.t !== undefined;
    pose = frozen ? target : smoothPose(pose, target, dt);

    const mouthGoal = d?.mouth ?? mouthTarget(mouthInput);
    // Opening is quick, closing a little slower: reads as speech rather than chatter.
    mouth = frozen ? mouthGoal : smoothTo(mouth, mouthGoal, mouthGoal > mouth ? 22 : 14, dt);

    breathPhase += Math.min(dt, 0.05) * Math.PI * 2 * pose.breathRate;
    const still = input.reducedMotion || frozen;
    apply(pose, {
      blink: d?.blink ?? (still ? 0 : blink.closure(now)),
      mouth,
      breathPhase: frozen ? Math.PI / 2 : breathPhase,
      saccade: still || input.state === "thinking" ? { x: 0, y: 0 } : saccade.at(now),
    });
  }

  // ------------------------------------------------------------------ observers
  const resize = new ResizeObserver((entries) => {
    const box = entries[0]?.contentRect;
    if (!box) return;
    width = Math.round(box.width);
    height = Math.round(box.height);
    if (width > 0 && height > 0) {
      renderer.setSize(width, height, false);
      fitCamera(width, height);
    }
    sync();
  });
  resize.observe(container);

  const io = new IntersectionObserver((entries) => {
    onScreen = entries.some((e) => e.isIntersecting);
    sync();
  });
  io.observe(container);

  const onVisibility = () => sync();
  document.addEventListener("visibilitychange", onVisibility);

  const onLost = (e: Event) => {
    e.preventDefault();
    fail(new Error("WebGL context lost"));
  };
  canvas.addEventListener("webglcontextlost", onLost);

  function fail(e: unknown) {
    if (disposed) return;
    handle.dispose();
    options.onError?.(e);
  }

  const handle: AvatarHandle = {
    setInput(next) {
      if (next.state === "speaking" && input.state !== "speaking") speakingSince = performance.now();
      const text = next.speechText ?? "";
      if (text !== timelineText) {
        timelineText = text;
        timeline = text ? buildSpeechTimeline(text) : EMPTY_TIMELINE;
        if (next.state === "speaking") speakingSince = performance.now();
      }
      input = next;
      sync();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      resize.disconnect();
      io.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      canvas.removeEventListener("webglcontextlost", onLost);
      model?.dispose();
      disposeTree(scene);
      palette.gradient.dispose();
      palette.softGradient.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
    },
  };
  return handle;
}
