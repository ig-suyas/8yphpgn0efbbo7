// Shared types for the avatar's pure logic (no three.js, no React).
import type { Expression } from "./expressions";

/** Same union as InterviewerStage's `state` prop. */
export type InterviewerState = "idle" | "listening" | "thinking" | "speaking";
export const INTERVIEWER_STATES: readonly InterviewerState[] = ["idle", "listening", "thinking", "speaking"];

/** Dev preview: freeze time and force parts of the pose for screenshots. */
export interface AvatarDebug {
  /** Frozen time in seconds (also the ms into speech: t * 1000). */
  t?: number;
  mouth?: number;
  gesture?: Gesture;
  expression?: Expression;
  blink?: number;
}

export const GESTURES = ["rest", "open_palm", "emphasis"] as const;
export type Gesture = (typeof GESTURES)[number];

/** One arm's joint angles in radians (the renderer mirrors them for the other side). */
export interface ArmPose {
  /** Upper arm swing: negative = forward. */
  pitch: number;
  /** Upper arm away from the body: positive = outward. */
  roll: number;
  /** Upper arm twist / sweep across the body: positive = inward. */
  yaw: number;
  /** Elbow bend, 0 = straight. */
  elbow: number;
  /** Wrist bend: positive = palm turns up. */
  wristPitch: number;
  /** Forearm twist: positive = palm faces the camera / up. */
  wristRoll: number;
}

export interface Pose {
  /** Head angles (radians). pitch + = nod down, yaw + = turn to the viewer's right, roll + = tilt. */
  headPitch: number;
  headYaw: number;
  headRoll: number;
  /** Upper body lean forward (radians). */
  lean: number;
  /** Gaze direction, -1..1 (x + = viewer's right, y + = up). */
  gazeX: number;
  gazeY: number;
  /** Face (see FaceParams). */
  smile: number;
  browRaise: number;
  browAsym: number;
  eyeSquint: number;
  /** Breathing: cycles per second and depth multiplier. */
  breathRate: number;
  breathDepth: number;
  /** Arms: armR is the arm on the viewer's right (it does the gesturing), armL the other one. */
  armR: ArmPose;
  armL: ArmPose;
}
