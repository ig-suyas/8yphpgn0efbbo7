// Randomized schedules for blinks and tiny gaze saccades. The clock is injected: callers pass the
// current time in milliseconds, so tests drive them with a fake clock and a seeded random source.

export type Rng = () => number;

/** Small seeded PRNG (mulberry32) for deterministic tests and stable previews. */
export function seededRng(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface BlinkOptions {
  rng?: Rng;
  /** Gap between blinks, ms (uniform between min and max). */
  minGapMs?: number;
  maxGapMs?: number;
  /** One blink, close + open, ms. */
  durationMs?: number;
  /** Chance that a blink is followed quickly by a second one. */
  doubleChance?: number;
}

export interface BlinkScheduler {
  /** Eyelid closure at `nowMs`: 0 open, 1 closed. Call with a non-decreasing clock. */
  closure(nowMs: number): number;
  /** Number of blinks started so far. */
  readonly count: number;
}

/** Closure shape of one blink: a quick close (40 %) and a slower open (60 %). */
export function blinkShape(u: number): number {
  if (u <= 0 || u >= 1) return 0;
  return u < 0.4 ? Math.sin((u / 0.4) * (Math.PI / 2)) : Math.cos(((u - 0.4) / 0.6) * (Math.PI / 2));
}

export function createBlinkScheduler({ rng = Math.random, minGapMs = 2400, maxGapMs = 5600, durationMs = 170, doubleChance = 0.14 }: BlinkOptions = {}): BlinkScheduler {
  let next: number | null = null;
  let count = 0;
  const gap = () => minGapMs + rng() * (maxGapMs - minGapMs);
  return {
    get count() {
      return count;
    },
    closure(nowMs: number) {
      if (next === null) next = nowMs + gap();
      // After a long pause (hidden tab) skip the backlog instead of blinking it all at once.
      if (nowMs > next + durationMs * 2) next = nowMs + rng() * minGapMs;
      if (nowMs < next) return 0;
      const u = (nowMs - next) / durationMs;
      if (u < 1) return blinkShape(u);
      count += 1; // counted when it finishes
      next = next + durationMs + (rng() < doubleChance ? 120 + rng() * 80 : gap());
      return 0;
    },
  };
}

export interface SaccadeOptions {
  rng?: Rng;
  minGapMs?: number;
  maxGapMs?: number;
  /** Largest offset, in gaze units (-1..1 covers the whole eye). */
  range?: number;
}

/** Tiny gaze jumps around the target, mostly near the center (toward the candidate). */
export function createSaccadeScheduler({ rng = Math.random, minGapMs = 700, maxGapMs = 2600, range = 0.12 }: SaccadeOptions = {}) {
  let next: number | null = null;
  let offset = { x: 0, y: 0 };
  return {
    at(nowMs: number): { x: number; y: number } {
      if (next === null || nowMs > next + maxGapMs * 2) next = nowMs + minGapMs;
      if (nowMs >= next) {
        // One in three saccades returns to dead center: eyes stay mostly on the candidate.
        offset = rng() < 0.34 ? { x: 0, y: 0 } : { x: (rng() * 2 - 1) * range, y: (rng() * 2 - 1) * range * 0.6 };
        next = nowMs + minGapMs + rng() * (maxGapMs - minGapMs);
      }
      return offset;
    },
  };
}
