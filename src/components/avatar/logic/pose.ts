// State -> target pose. Pure functions of (state, time, gesture, expression); the renderer smooths
// toward these targets every frame. Nothing here knows anything about the candidate's answer.
import { EXPRESSION_FACE, expressionForState, type Expression } from "./expressions";
import type { ArmPose, Gesture, InterviewerState, Pose } from "./types";

/** Hands low and relaxed, below the frame's bottom fade. */
export const ARM_REST: Readonly<ArmPose> = { pitch: -0.12, roll: 0.03, yaw: 0, elbow: 0.75, wristPitch: 0, wristRoll: 0 };
/** Forearm up, palm open and turned up toward the candidate. */
export const ARM_OPEN_PALM: Readonly<ArmPose> = { pitch: -0.14, roll: 0.44, yaw: -0.01, elbow: 2.16, wristPitch: 0.45, wristRoll: 1.45 };
/** A small raised hand for a light beat on a word. */
export const ARM_EMPHASIS: Readonly<ArmPose> = { pitch: -0.32, roll: 0.22, yaw: 0.19, elbow: 2.09, wristPitch: -0.15, wristRoll: 0.5 };

export const GESTURE_ARM: Readonly<Record<Gesture, Readonly<ArmPose>>> = {
  rest: ARM_REST,
  open_palm: ARM_OPEN_PALM,
  emphasis: ARM_EMPHASIS,
};

/** Small deterministic hash in [0, 1) for per-cycle variation (nods, sway). */
export function hash01(n: number): number {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

/** Occasional gentle nod while listening: some 4 s cycles carry one soft nod (radians, >= 0). */
export function nodAt(t: number): number {
  const period = 4.2;
  const k = Math.floor(t / period);
  const u = (t - k * period) / 1.0; // the nod lasts one second
  if (u >= 1 || hash01(k) < 0.4) return 0;
  return Math.sin(Math.PI * u) ** 2 * (0.05 + 0.03 * hash01(k + 17));
}

export interface PoseInput {
  state: InterviewerState;
  /** Seconds since the avatar started (any monotonic clock). */
  t: number;
  gesture?: Gesture;
  /** Forces an expression (dev preview); default comes from the state. */
  expression?: Expression;
  reducedMotion?: boolean;
}

/** Calm static pose for prefers-reduced-motion: the same for every state, only a slow breath. */
export function reducedMotionPose(expression: Expression = "neutral"): Pose {
  const face = EXPRESSION_FACE[expression];
  return {
    headPitch: 0,
    headYaw: 0,
    headRoll: 0.02,
    lean: 0,
    gazeX: 0,
    gazeY: 0,
    ...face,
    breathRate: 1 / 7,
    breathDepth: 0.6,
    armR: { ...ARM_REST },
    armL: { ...ARM_REST },
  };
}

export function targetPose({ state, t, gesture = "rest", expression, reducedMotion = false }: PoseInput): Pose {
  if (reducedMotion) return reducedMotionPose();
  const face = EXPRESSION_FACE[expression ?? expressionForState(state)];
  const sin = (f: number, phase = 0) => Math.sin(t * f * Math.PI * 2 + phase);
  const base: Pose = {
    headPitch: 0,
    headYaw: 0,
    headRoll: 0,
    lean: 0,
    gazeX: 0,
    gazeY: 0,
    ...face,
    breathRate: 1 / 5,
    breathDepth: 1,
    armR: { ...ARM_REST },
    armL: { ...ARM_REST },
  };

  switch (state) {
    case "idle":
      return {
        ...base,
        headPitch: 0.015 * sin(0.05, 1),
        headYaw: 0.035 * sin(0.035) + 0.01 * sin(0.11, 2),
        headRoll: 0.015 * sin(0.04, 0.5),
      };
    case "listening":
      // Attentive: a little forward, a soft tilt, occasional nods, hands relaxed.
      return {
        ...base,
        headPitch: 0.03 + nodAt(t),
        headYaw: 0.02 * sin(0.05),
        headRoll: 0.085 + 0.01 * sin(0.07),
        lean: 0.035,
        breathRate: 1 / 4.6,
      };
    case "thinking":
      // A soft glance aside and up, one brow lifted; the hands stay still.
      return {
        ...base,
        headPitch: -0.04,
        headYaw: -0.11 + 0.01 * sin(0.06),
        headRoll: -0.04,
        gazeX: -0.62,
        gazeY: 0.26,
        breathRate: 1 / 5.4,
      };
    case "speaking": {
      const arm = GESTURE_ARM[gesture];
      return {
        ...base,
        headPitch: 0.02 * sin(0.21, 0.3) + 0.012 * sin(0.53),
        headYaw: 0.045 * sin(0.13) + 0.015 * sin(0.37, 1.2),
        headRoll: 0.022 * sin(0.11, 2.1),
        lean: 0.02,
        breathRate: 1 / 4.2,
        armR: { ...arm },
        // The other hand joins only for the open palm, and only a little.
        armL: gesture === "open_palm" ? { ...ARM_REST, pitch: -0.2, elbow: 1.05 } : { ...ARM_REST },
      };
    }
  }
}
