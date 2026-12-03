// Exponential smoothing with a capped time step: after a dropped frame or a hidden tab the avatar
// eases toward its target instead of snapping.
import type { ArmPose, Pose } from "./types";

/** Largest time step used for smoothing, in seconds. */
export const MAX_DT = 1 / 20;

export function capDt(dt: number): number {
  if (!Number.isFinite(dt) || dt <= 0) return 0;
  return Math.min(dt, MAX_DT);
}

/** Move `current` toward `target`; `rate` is per second (higher = faster). Never overshoots. */
export function smoothTo(current: number, target: number, rate: number, dt: number): number {
  const k = 1 - Math.exp(-Math.max(0, rate) * capDt(dt));
  return current + (target - current) * k;
}

function smoothArm(c: ArmPose, t: ArmPose, rate: number, dt: number): ArmPose {
  return {
    pitch: smoothTo(c.pitch, t.pitch, rate, dt),
    roll: smoothTo(c.roll, t.roll, rate, dt),
    yaw: smoothTo(c.yaw, t.yaw, rate, dt),
    elbow: smoothTo(c.elbow, t.elbow, rate, dt),
    wristPitch: smoothTo(c.wristPitch, t.wristPitch, rate, dt),
    wristRoll: smoothTo(c.wristRoll, t.wristRoll, rate, dt),
  };
}

export interface PoseRates {
  head: number;
  gaze: number;
  face: number;
  arms: number;
  body: number;
}

export const DEFAULT_RATES: PoseRates = { head: 3.2, gaze: 9, face: 4, arms: 3, body: 2 };

/** Smooth every field of a pose toward a target, with different speeds per body part. */
export function smoothPose(cur: Pose, target: Pose, dt: number, rates: PoseRates = DEFAULT_RATES): Pose {
  const s = (key: keyof Omit<Pose, "armL" | "armR">, rate: number) => smoothTo(cur[key], target[key], rate, dt);
  return {
    headPitch: s("headPitch", rates.head),
    headYaw: s("headYaw", rates.head),
    headRoll: s("headRoll", rates.head),
    lean: s("lean", rates.body),
    gazeX: s("gazeX", rates.gaze),
    gazeY: s("gazeY", rates.gaze),
    smile: s("smile", rates.face),
    browRaise: s("browRaise", rates.face),
    browAsym: s("browAsym", rates.face),
    eyeSquint: s("eyeSquint", rates.face),
    breathRate: s("breathRate", rates.body),
    breathDepth: s("breathDepth", rates.body),
    armR: smoothArm(cur.armR, target.armR, rates.arms, dt),
    armL: smoothArm(cur.armL, target.armL, rates.arms, dt),
  };
}
