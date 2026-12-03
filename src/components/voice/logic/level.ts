// Loudness helpers shared by the mic meter, the end-of-speech detector and the interviewer's lip sync.
// Pure.

/** Root-mean-square of time-domain samples (-1..1), mapped to a 0..1 level (speech is ~0.15-0.6). */
export function rmsLevel(samples: Float32Array | number[]): number {
  if (!samples.length) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return Math.min(1, Math.sqrt(sum / samples.length) * 4);
}

/**
 * One smoothing step: fast attack, slower release, so the level rises with a syllable and falls
 * gently between them. `dtMs` is the time since the previous step.
 */
export function smoothLevel(prev: number, next: number, dtMs: number, attackMs = 40, releaseMs = 180): number {
  const tau = next > prev ? attackMs : releaseMs;
  const k = 1 - Math.exp(-Math.max(0, dtMs) / tau);
  return prev + (next - prev) * k;
}

/** A tiny observable value for levels updated every frame (only subscribers re-render). */
export interface LevelStore {
  get(): number;
  set(value: number): void;
  subscribe(listener: () => void): () => void;
}

export function createLevelStore(initial = 0): LevelStore {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(v) {
      if (Math.abs(v - value) < 0.004 && !(v === 0 && value !== 0)) return;
      value = v;
      listeners.forEach((l) => l());
    },
    subscribe(l) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
}
