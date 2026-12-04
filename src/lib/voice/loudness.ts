// Loudness for the interviewer's voice: ITU-R BS.1770 integrated loudness (K-weighting, 400 ms blocks,
// absolute and relative gates), silence trimming, normalization and boundary fades. Pure, NO IMPORTS:
// `npm run voice:build` uses it on every pre-generated clip and the Kokoro worker on every sentence it
// makes, so clips and runtime speech land at the same level (no loudness jumps between sentences).

/** Target loudness of every interviewer sentence. */
export const TARGET_LUFS = -16;
/** Highest sample peak after normalization. */
export const PEAK_DBFS = -1;
/** Fade at both ends of every segment (removes clicks where segments join). */
export const FADE_MS = 8;

interface Biquad {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

/** The two K-weighting stages for any sample rate (pre-filter shelf + RLB high-pass), normalized by a0. */
export function kWeightingFilters(rate: number): [Biquad, Biquad] {
  // Shelf (BS.1770 stage 1): +4 dB above ~1.5 kHz (RBJ high shelf, as in pyloudnorm's K-weighting).
  const G = 4;
  const Q1 = 1 / Math.sqrt(2);
  const fc1 = 1500;
  const A = Math.pow(10, G / 40);
  const w1 = (2 * Math.PI * fc1) / rate;
  const al1 = Math.sin(w1) / (2 * Q1);
  const cos1 = Math.cos(w1);
  const sA = Math.sqrt(A);
  const a0s = A + 1 - (A - 1) * cos1 + 2 * sA * al1;
  const shelf: Biquad = {
    b0: (A * (A + 1 + (A - 1) * cos1 + 2 * sA * al1)) / a0s,
    b1: (-2 * A * (A - 1 + (A + 1) * cos1)) / a0s,
    b2: (A * (A + 1 + (A - 1) * cos1 - 2 * sA * al1)) / a0s,
    a1: (2 * (A - 1 - (A + 1) * cos1)) / a0s,
    a2: (A + 1 - (A - 1) * cos1 - 2 * sA * al1) / a0s,
  };
  // High-pass (stage 2).
  const Q2 = 0.5;
  const fc2 = 38;
  const w2 = (2 * Math.PI * fc2) / rate;
  const al2 = Math.sin(w2) / (2 * Q2);
  const cos2 = Math.cos(w2);
  const a0h = 1 + al2;
  const hp: Biquad = {
    b0: (1 + cos2) / 2 / a0h,
    b1: -(1 + cos2) / a0h,
    b2: (1 + cos2) / 2 / a0h,
    a1: (-2 * cos2) / a0h,
    a2: (1 - al2) / a0h,
  };
  return [shelf, hp];
}

function filter(x: ArrayLike<number>, f: Biquad): Float64Array {
  const y = new Float64Array(x.length);
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const xi = x[i];
    const yi = f.b0 * xi + f.b1 * x1 + f.b2 * x2 - f.a1 * y1 - f.a2 * y2;
    y[i] = yi;
    x2 = x1;
    x1 = xi;
    y2 = y1;
    y1 = yi;
  }
  return y;
}

const lufs = (meanSquare: number) => -0.691 + 10 * Math.log10(meanSquare);

/** Integrated loudness in LUFS (mono). -Infinity for silence. */
export function integratedLoudness(samples: ArrayLike<number>, rate: number): number {
  if (samples.length === 0) return -Infinity;
  const [shelf, hp] = kWeightingFilters(rate);
  const y = filter(filter(samples, shelf), hp);
  const block = Math.round(0.4 * rate);
  const step = Math.round(0.1 * rate);
  const z: number[] = [];
  if (y.length <= block) {
    let s = 0;
    for (let i = 0; i < y.length; i++) s += y[i] * y[i];
    z.push(s / y.length);
  } else {
    for (let start = 0; start + block <= y.length; start += step) {
      let s = 0;
      for (let i = start; i < start + block; i++) s += y[i] * y[i];
      z.push(s / block);
    }
  }
  const abs = z.filter((v) => v > 0 && lufs(v) > -70);
  if (!abs.length) return -Infinity;
  const relGate = lufs(abs.reduce((a, b) => a + b, 0) / abs.length) - 10;
  const rel = abs.filter((v) => lufs(v) > relGate);
  if (!rel.length) return -Infinity;
  return lufs(rel.reduce((a, b) => a + b, 0) / rel.length);
}

export function peak(samples: ArrayLike<number>): number {
  let p = 0;
  for (let i = 0; i < samples.length; i++) p = Math.max(p, Math.abs(samples[i]));
  return p;
}

export const dbToGain = (db: number) => Math.pow(10, db / 20);
export const gainToDb = (g: number) => 20 * Math.log10(g);

/** The gain that brings the samples to the target loudness without the peak going above PEAK_DBFS. */
export function normalizeGain(samples: ArrayLike<number>, rate: number, target = TARGET_LUFS, peakDb = PEAK_DBFS): number {
  const l = integratedLoudness(samples, rate);
  if (!Number.isFinite(l)) return 1;
  const p = peak(samples);
  let g = dbToGain(target - l);
  if (p > 0) g = Math.min(g, dbToGain(peakDb) / p);
  return Math.min(g, 20); // never boost noise wildly
}

/**
 * Drop leading and trailing silence (below `thresholdDb` relative to the segment's peak, measured in
 * 10 ms windows), keeping a short margin so word onsets and tails are never clipped.
 */
export function trimSilence(samples: Float32Array, rate: number, thresholdDb = -40, marginMs = 30): Float32Array {
  const p = peak(samples);
  if (p === 0) return samples.subarray(0, 0);
  const thr = p * dbToGain(thresholdDb);
  const win = Math.max(1, Math.round(rate * 0.01));
  const loud = (from: number) => {
    let s = 0;
    const end = Math.min(samples.length, from + win);
    for (let i = from; i < end; i++) s += samples[i] * samples[i];
    return Math.sqrt(s / Math.max(1, end - from)) >= thr;
  };
  let a = 0;
  while (a < samples.length && !loud(a)) a += win;
  let b = samples.length - win;
  while (b > a && !loud(b)) b -= win;
  const margin = Math.round((rate * marginMs) / 1000);
  return samples.subarray(Math.max(0, a - margin), Math.min(samples.length, b + win + margin));
}

/** Raised-cosine fade in and out, in place. */
export function applyFades(samples: Float32Array, rate: number, ms = FADE_MS): Float32Array {
  const n = Math.min(Math.floor(samples.length / 2), Math.round((rate * ms) / 1000));
  for (let i = 0; i < n; i++) {
    const g = 0.5 - 0.5 * Math.cos((Math.PI * i) / n);
    samples[i] *= g;
    samples[samples.length - 1 - i] *= g;
  }
  return samples;
}

/** Most gain reduction the limiter may apply (more would sound squashed; the clip stays a bit quieter). */
export const MAX_LIMIT_DB = 6;

/**
 * Soft peak limiter, in place: no sample above `ceiling`. The gain dips smoothly around each peak
 * (5 ms look-ahead / attack, 80 ms release) instead of clipping. Every pass only lowers the gain, so
 * the ceiling always holds.
 */
export function limitPeaks(x: Float32Array, rate: number, ceiling = dbToGain(PEAK_DBFS)): Float32Array {
  const n = x.length;
  if (!n || peak(x) <= ceiling) return x;
  const r = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.abs(x[i]);
    r[i] = a > ceiling ? ceiling / a : 1;
  }
  // Sliding minimum over +-L samples (look-ahead and hold).
  const L = Math.max(1, Math.round(rate * 0.005));
  const m = new Float32Array(n);
  const dq: number[] = [];
  let head = 0;
  for (let i = 0; i < n + L; i++) {
    if (i < n) {
      while (dq.length > head && r[dq[dq.length - 1]] >= r[i]) dq.pop();
      dq.push(i);
    }
    const c = i - L;
    if (c >= 0) {
      while (dq[head] < c - L) head++;
      m[c] = r[dq[head]];
    }
  }
  // Release (forward) and attack (backward) smoothing; both only lower the gain.
  const rel = 1 - Math.exp(-1 / (rate * 0.08));
  const att = 1 - Math.exp(-1 / (rate * 0.005));
  let e = 1;
  for (let i = 0; i < n; i++) {
    e = Math.min(m[i], e + (1 - e) * rel);
    m[i] = e;
  }
  e = 1;
  for (let i = n - 1; i >= 0; i--) {
    e = Math.min(m[i], e + (1 - e) * att);
    m[i] = e;
  }
  for (let i = 0; i < n; i++) x[i] *= m[i];
  return x;
}

/** Trim, normalize to TARGET_LUFS (peak-limited) and fade: one interviewer sentence ready to play. */
export function processSpeech(input: Float32Array, rate: number): Float32Array {
  const trimmed = trimSilence(input, rate);
  const out = new Float32Array(trimmed.length);
  const l = integratedLoudness(trimmed, rate);
  const p = peak(trimmed);
  if (!Number.isFinite(l) || p === 0) return applyFades(out.fill(0), rate);
  // Reach the target with the limiter, but never more than MAX_LIMIT_DB of reduction on the peaks.
  const maxG = Math.min(20, (dbToGain(PEAK_DBFS) * dbToGain(MAX_LIMIT_DB)) / p);
  let g = Math.min(maxG, dbToGain(TARGET_LUFS - l));
  // Limiting lowers the loudness a little: measure again and make up for it (twice is plenty).
  for (let pass = 0; ; pass++) {
    for (let i = 0; i < trimmed.length; i++) out[i] = trimmed[i] * g;
    limitPeaks(out, rate);
    const got = integratedLoudness(out, rate);
    const next = Math.min(maxG, g * dbToGain(TARGET_LUFS - got));
    if (pass >= 2 || !Number.isFinite(got) || Math.abs(TARGET_LUFS - got) < 0.3 || next <= g * 1.01) break;
    g = next;
  }
  return applyFades(out, rate);
}
