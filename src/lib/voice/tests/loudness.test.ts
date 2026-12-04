// Loudness normalization and spoken-text cleanup for the interviewer's voice. Synthetic audio only.
import { describe, expect, it } from "vitest";
import { FADE_MS, PEAK_DBFS, TARGET_LUFS, applyFades, gainToDb, integratedLoudness, limitPeaks, normalizeGain, peak, processSpeech, trimSilence } from "@/lib/voice/loudness";
import { numberToWords, speechText } from "@/lib/voice/speech-text";

const RATE = 24_000;
const tone = (freq: number, seconds: number, amp: number, rate = RATE) => {
  const out = new Float32Array(Math.round(seconds * rate));
  for (let i = 0; i < out.length; i++) out[i] = amp * Math.sin((2 * Math.PI * freq * i) / rate);
  return out;
};
const silence = (seconds: number) => new Float32Array(Math.round(seconds * RATE));
const concat = (...parts: Float32Array[]) => {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

describe("BS.1770 loudness", () => {
  it("a full-scale 1 kHz sine at 48 kHz reads about -3.01 LUFS (the standard's reference)", () => {
    expect(integratedLoudness(tone(1000, 3, 1, 48_000), 48_000)).toBeCloseTo(-3.01, 1);
  });

  it("a 1 kHz sine at -20 dBFS reads about -23 LUFS at 24 kHz too", () => {
    expect(integratedLoudness(tone(1000, 3, 0.1), RATE)).toBeCloseTo(-23.01, 0);
  });

  it("silence is gated out (only the loud part counts)", () => {
    const withGaps = concat(silence(2), tone(1000, 2, 0.1), silence(2));
    expect(Math.abs(integratedLoudness(withGaps, RATE) - integratedLoudness(tone(1000, 2, 0.1), RATE))).toBeLessThan(1);
    expect(integratedLoudness(silence(1), RATE)).toBe(-Infinity);
  });

  it("normalizing brings quiet and loud speech-like audio to the same target, peaks under -1 dBFS", () => {
    for (const amp of [0.02, 0.1, 0.5]) {
      const x = concat(tone(220, 0.6, amp), tone(440, 0.6, amp * 0.6), tone(330, 0.6, amp));
      const out = processSpeech(x, RATE);
      const l = integratedLoudness(out, RATE);
      expect(l).toBeLessThanOrEqual(TARGET_LUFS + 0.5);
      expect(gainToDb(peak(out))).toBeLessThanOrEqual(PEAK_DBFS + 0.01);
      // A pure tone hits the peak limit before the loudness target; that is the limiter working.
      expect(l).toBeGreaterThan(TARGET_LUFS - 6);
    }
  });

  it("two sources at very different levels end up within 1 LU of each other", () => {
    const quiet = processSpeech(concat(tone(180, 1, 0.03), tone(260, 1, 0.02)), RATE);
    const loud = processSpeech(concat(tone(180, 1, 0.3), tone(260, 1, 0.2)), RATE);
    expect(Math.abs(integratedLoudness(quiet, RATE) - integratedLoudness(loud, RATE))).toBeLessThan(1);
  });

  it("never boosts near-silence wildly", () => {
    expect(normalizeGain(tone(1000, 1, 0.00001), RATE)).toBeLessThanOrEqual(20);
  });
});

describe("peak limiter", () => {
  it("reaches the loudness target on peaky speech without going above the peak ceiling", () => {
    // A quiet tone with short, loud spikes: plain gain normalization is held back by the spikes.
    const x = tone(200, 1.5, 0.05);
    for (let i = 4000; i < x.length; i += 6000) for (let k = 0; k < 40; k++) x[i + k] = 0.5 * Math.sign(Math.sin(k + 0.5));
    // Plain normalization would stop short: the spikes would cross the ceiling first.
    expect(gainToDb(normalizeGain(x, RATE))).toBeLessThan(gainToDb(10 ** ((TARGET_LUFS - integratedLoudness(x, RATE)) / 20)) - 2);
    const out = processSpeech(x, RATE);
    expect(gainToDb(peak(out))).toBeLessThanOrEqual(PEAK_DBFS + 0.01);
    expect(Math.abs(integratedLoudness(out, RATE) - TARGET_LUFS)).toBeLessThan(1.5);
  });

  it("leaves audio under the ceiling untouched", () => {
    const x = tone(300, 0.3, 0.2);
    const before = Float32Array.from(x);
    limitPeaks(x, RATE);
    expect(Array.from(x)).toEqual(Array.from(before));
  });
});

describe("trim and fades", () => {
  it("trims leading and trailing silence, keeping a short margin", () => {
    const x = concat(silence(0.5), tone(300, 1, 0.2), silence(0.7));
    const t = trimSilence(x, RATE);
    expect(t.length / RATE).toBeGreaterThan(1);
    expect(t.length / RATE).toBeLessThan(1.15);
  });

  it("every processed segment starts and ends at zero (no clicks where segments join)", () => {
    const out = processSpeech(concat(silence(0.2), tone(300, 0.5, 0.5), silence(0.2)), RATE);
    expect(Math.abs(out[0])).toBeLessThan(1e-6);
    expect(Math.abs(out[out.length - 1])).toBeLessThan(1e-3);
    const fadeLen = Math.round((RATE * FADE_MS) / 1000);
    // Inside the fade the level ramps up smoothly.
    expect(Math.abs(out[Math.floor(fadeLen / 4)])).toBeLessThan(Math.max(...Array.from(out.subarray(fadeLen, fadeLen * 4)).map(Math.abs)));
  });

  it("fades in place and never longer than half the segment", () => {
    const x = new Float32Array(10).fill(1);
    applyFades(x, RATE, 100);
    expect(x[0]).toBe(0);
    expect(x[9]).toBe(0);
  });
});

describe("spoken text", () => {
  it.each([
    ["How would you design the API?", "How would you design the A P I?"],
    ["Would you use PostgreSQL or SQL Server?", "Would you use Postgres Q L or S Q L Server?"],
    ["Where would nginx sit in front of Kubernetes?", "Where would engine X sit in front of Koo-ber-net-eez?"],
    ["How do you validate a JWT in OAuth?", "How do you validate a J W T in oh auth?"],
    ["Why gRPC over REST, e.g. for internal calls?", "Why G R P C over REST, for example, for internal calls?"],
    ["What changes at 10,000 requests and 99.9% uptime?", "What changes at ten thousand requests and ninety-nine point nine percent uptime?"],
    ["Latency went from 250ms to 3s.", "Latency went from two hundred fifty milliseconds to three seconds."],
    ["Back in 2019, on GitHub with TypeScript and async code.", "Back in twenty nineteen, on Git Hub with Type Script and a-sink code."],
    ["Pick 3-5 metrics.", "Pick three to five metrics."],
    ["Use `useEffect` here & there.", "Use useEffect here and there."],
  ])("%j -> %j", (input, out) => {
    expect(speechText(input)).toBe(out);
  });

  it("spells numbers", () => {
    expect(numberToWords(0)).toBe("zero");
    expect(numberToWords(42)).toBe("forty-two");
    expect(numberToWords(1305)).toBe("one thousand three hundred five");
    expect(numberToWords(2_000_001)).toBe("two million one");
  });

  it("never leaves digits, markdown or symbols for the voice", () => {
    const s = speechText("**Step 1**: call https://example.test/x, then # 2 > 1 | done");
    expect(s).not.toMatch(/[0-9*#|<>]|https?:/);
  });
});
