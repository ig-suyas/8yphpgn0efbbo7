// When to show the 3D avatar and when to fall back to the orb (silently).

/**
 * Default when NEXT_PUBLIC_INTERVIEWER_AVATAR is not set. Set the env var to "on" or "off" to
 * override (read at build time, like every NEXT_PUBLIC_ variable).
 */
export const AVATAR_DEFAULT_ON = false;

export function avatarFlagOn(raw: string | undefined = process.env.NEXT_PUBLIC_INTERVIEWER_AVATAR): boolean {
  const v = (raw ?? "").trim().toLowerCase();
  if (["on", "1", "true", "yes"].includes(v)) return true;
  if (["off", "0", "false", "no"].includes(v)) return false;
  return AVATAR_DEFAULT_ON;
}

/** True when a WebGL context can be created. Any error counts as "no". */
export function hasWebGL(makeCanvas: () => HTMLCanvasElement | null = () => (typeof document === "undefined" ? null : document.createElement("canvas"))): boolean {
  try {
    const canvas = makeCanvas();
    if (!canvas || typeof canvas.getContext !== "function") return false;
    const gl = (canvas.getContext("webgl2") ?? canvas.getContext("webgl")) as WebGLRenderingContext | null;
    if (!gl) return false;
    // Free the probe context right away so it does not count against the browser's limit.
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return true;
  } catch {
    return false;
  }
}

export type StageMode = "avatar" | "orb";

export interface StageModeInput {
  /** The feature flag (or a dev-preview override). */
  enabled: boolean;
  /** WebGL availability; null while not yet checked (server render, first paint). */
  webgl: boolean | null;
  /** The avatar failed to load, threw, or lost its context. */
  failed: boolean;
}

/** The orb is the answer whenever anything about the avatar is off or unknown-and-failed. */
export function chooseStageMode({ enabled, webgl, failed }: StageModeInput): StageMode {
  if (!enabled || failed || webgl === false) return "orb";
  return "avatar";
}
