// Pure avatar logic: state -> pose, blink scheduling (injected clock), lip sync from text, audio
// priority, smoothing with a capped dt, the allowed expression set, reduced motion and the orb fallback.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BRAND, DEFAULT_AVATAR, HAIR_STYLES, resolveAvatarConfig } from "../config";
import { EXPRESSION_FACE, EXPRESSIONS, FACE_LIMITS, expressionForState, isExpression } from "../logic/expressions";
import { ARM_REST, GESTURE_ARM, nodAt, reducedMotionPose, targetPose } from "../logic/pose";
import { capDt, MAX_DT, smoothPose, smoothTo } from "../logic/smoothing";
import { audioToMouth, buildSpeechTimeline, countSyllables, EMPTY_TIMELINE, envelopeAt, gestureAt, mouthSource, mouthTarget } from "../logic/speech";
import { avatarFlagOn, AVATAR_DEFAULT_ON, chooseStageMode, hasWebGL } from "../logic/support";
import { blinkShape, createBlinkScheduler, createSaccadeScheduler, seededRng } from "../logic/timing";
import { GESTURES, INTERVIEWER_STATES, type Pose } from "../logic/types";

const numbers = (p: Pose): number[] => [
  ...Object.entries(p)
    .filter(([, v]) => typeof v === "number")
    .map(([, v]) => v as number),
  ...Object.values(p.armL),
  ...Object.values(p.armR),
];

describe("state -> target pose", () => {
  it("returns finite numbers for every state over time", () => {
    for (const state of INTERVIEWER_STATES) {
      for (let t = 0; t < 30; t += 0.37) {
        for (const g of GESTURES) expect(numbers(targetPose({ state, t, gesture: g })).every(Number.isFinite)).toBe(true);
      }
    }
  });

  it("listening tilts the head and leans in; idle does not", () => {
    const listen = targetPose({ state: "listening", t: 2 });
    const idle = targetPose({ state: "idle", t: 2 });
    expect(listen.headRoll).toBeGreaterThan(0.05);
    expect(listen.lean).toBeGreaterThan(0);
    expect(Math.abs(idle.headRoll)).toBeLessThan(0.03);
    expect(idle.lean).toBe(0);
  });

  it("listening has occasional gentle nods (some cycles nod, some do not, never large)", () => {
    const peaks = Array.from({ length: 40 }, (_, k) => Math.max(...Array.from({ length: 20 }, (_, i) => nodAt(k * 4.2 + i * 0.05))));
    expect(peaks.some((p) => p > 0.03)).toBe(true);
    expect(peaks.some((p) => p === 0)).toBe(true);
    expect(Math.max(...peaks)).toBeLessThan(0.1);
  });

  it("thinking glances aside with a lifted brow and keeps the hands still", () => {
    const p = targetPose({ state: "thinking", t: 3, gesture: "open_palm" });
    expect(Math.abs(p.gazeX)).toBeGreaterThan(0.4);
    expect(p.browAsym).toBeGreaterThan(0.3);
    expect(p.armR).toEqual(ARM_REST);
    expect(p.armL).toEqual(ARM_REST);
  });

  it("gestures only move the arms while speaking", () => {
    for (const state of INTERVIEWER_STATES) {
      const p = targetPose({ state, t: 1, gesture: "open_palm" });
      if (state === "speaking") expect(p.armR).toEqual(GESTURE_ARM.open_palm);
      else expect(p.armR).toEqual(ARM_REST);
    }
    expect(targetPose({ state: "speaking", t: 1, gesture: "emphasis" }).armR).toEqual(GESTURE_ARM.emphasis);
    expect(targetPose({ state: "speaking", t: 1, gesture: "rest" }).armR).toEqual(ARM_REST);
  });

  it("idle keeps the eyes on the candidate", () => {
    const p = targetPose({ state: "idle", t: 5 });
    expect(p.gazeX).toBe(0);
    expect(p.gazeY).toBe(0);
  });
});

describe("blink scheduler (injected clock)", () => {
  const run = (seed: number, ms: number, step = 10) => {
    const b = createBlinkScheduler({ rng: seededRng(seed) });
    const values: number[] = [];
    for (let t = 0; t <= ms; t += step) values.push(b.closure(t));
    return { b, values };
  };

  it("does not blink before the minimum gap", () => {
    const b = createBlinkScheduler({ rng: seededRng(1), minGapMs: 2000, maxGapMs: 4000 });
    for (let t = 0; t < 2000; t += 5) expect(b.closure(t)).toBe(0);
  });

  it("blinks on a randomized schedule at a natural rate", () => {
    const { b, values } = run(42, 60_000);
    expect(b.count).toBeGreaterThanOrEqual(9); // >= one per ~5.6 s
    expect(b.count).toBeLessThanOrEqual(32); // <= one per ~2.4 s plus doubles
    expect(Math.max(...values)).toBeGreaterThan(0.9);
    expect(values.every((v) => v >= 0 && v <= 1)).toBe(true);
    // Randomized: the gaps between blink starts are not all the same.
    const starts: number[] = [];
    values.forEach((v, i) => v > 0 && (values[i - 1] ?? 0) === 0 && starts.push(i));
    const gaps = starts.slice(1).map((s, i) => s - starts[i]);
    expect(new Set(gaps).size).toBeGreaterThan(3);
  });

  it("is deterministic for the same seed and clock", () => {
    expect(run(7, 20_000).values).toEqual(run(7, 20_000).values);
    expect(run(7, 20_000).values).not.toEqual(run(8, 20_000).values);
  });

  it("skips the backlog after a long pause instead of blinking it all", () => {
    const b = createBlinkScheduler({ rng: seededRng(3) });
    b.closure(0);
    b.closure(600_000);
    let closedFrames = 0;
    for (let t = 600_000; t < 600_400; t += 10) closedFrames += b.closure(t) > 0 ? 1 : 0;
    expect(closedFrames).toBeLessThan(20);
  });

  it("closes quickly and opens more slowly", () => {
    expect(blinkShape(0)).toBe(0);
    expect(blinkShape(0.4)).toBeCloseTo(1);
    expect(blinkShape(1)).toBe(0);
    expect(blinkShape(0.2)).toBeGreaterThan(blinkShape(0.8));
  });

  it("saccades stay small and often return to the center", () => {
    const s = createSaccadeScheduler({ rng: seededRng(5), range: 0.12 });
    const seen = Array.from({ length: 600 }, (_, i) => s.at(i * 50));
    expect(seen.every((o) => Math.abs(o.x) <= 0.12 && Math.abs(o.y) <= 0.12)).toBe(true);
    expect(seen.some((o) => o.x === 0 && o.y === 0)).toBe(true);
    expect(seen.some((o) => o.x !== 0)).toBe(true);
  });
});

describe("lip sync from text", () => {
  it("counts syllables roughly", () => {
    expect(countSyllables("cat")).toBe(1);
    expect(countSyllables("interview")).toBe(3);
    expect(countSyllables("make")).toBe(1);
    expect(countSyllables("table")).toBe(2);
    expect(countSyllables("2026")).toBe(4);
    expect(countSyllables("—")).toBe(0);
  });

  it("non-empty text moves the mouth", () => {
    const tl = buildSpeechTimeline("Could you walk me through a project you are proud of?");
    expect(tl.total).toBeGreaterThan(1500);
    const samples = Array.from({ length: Math.ceil(tl.total / 20) }, (_, i) => envelopeAt(tl, i * 20));
    expect(Math.max(...samples)).toBeGreaterThan(0.5);
    expect(samples.filter((v) => v > 0.2).length).toBeGreaterThan(samples.length / 4);
  });

  it("empty text does not move the mouth", () => {
    for (const text of ["", "   ", "\n"]) {
      const tl = buildSpeechTimeline(text);
      expect(tl.total).toBe(0);
      for (let ms = 0; ms < 3000; ms += 50) expect(mouthTarget({ state: "speaking", timeline: tl, elapsedMs: ms })).toBe(0);
    }
  });

  it("silence closes it: before, after, and in the pause after a sentence", () => {
    const tl = buildSpeechTimeline("Thanks. Tell me more.");
    expect(envelopeAt(tl, -10)).toBe(0);
    expect(envelopeAt(tl, tl.total)).toBe(0);
    expect(envelopeAt(tl, tl.total + 5000)).toBe(0);
    const firstWordEnd = tl.words[0].end;
    expect(envelopeAt(tl, firstWordEnd + 100)).toBe(0); // inside the 420 ms stop after "Thanks."
    expect(audioToMouth(0)).toBe(0);
    expect(audioToMouth(0.02)).toBe(0);
  });

  it("is deterministic and bounded", () => {
    const a = buildSpeechTimeline("Hello there, how are you today?");
    expect(buildSpeechTimeline("Hello there, how are you today?")).toEqual(a);
    for (let ms = 0; ms < a.total; ms += 7) {
      const v = envelopeAt(a, ms);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
    }
  });

  it("only speaks in the speaking state", () => {
    const tl = buildSpeechTimeline("A sentence with plenty of syllables to say.");
    const ms = tl.syllables[2].start + tl.syllables[2].dur / 2;
    expect(mouthTarget({ state: "speaking", timeline: tl, elapsedMs: ms })).toBeGreaterThan(0);
    for (const state of ["idle", "listening", "thinking"] as const) {
      expect(mouthTarget({ state, timeline: tl, elapsedMs: ms, audioLevel: 0.9 })).toBe(0);
    }
  });

  it("times gestures to phrases: open palm first, back to rest at phrase edges", () => {
    const tl = buildSpeechTimeline("Thanks for walking me through that example in detail. What would you change about the rollout if you did it again?");
    const p0 = tl.phrases[0];
    const mid = (p0.start + p0.end) / 2;
    expect(gestureAt({ state: "speaking", timeline: tl, elapsedMs: mid })).toBe("open_palm");
    expect(gestureAt({ state: "speaking", timeline: tl, elapsedMs: p0.start + 50 })).toBe("rest");
    expect(gestureAt({ state: "speaking", timeline: tl, elapsedMs: tl.total + 1000 })).toBe("rest");
    expect(gestureAt({ state: "listening", timeline: tl, elapsedMs: mid })).toBe("rest");
  });
});

describe("audioLevel priority over speechText", () => {
  const tl = buildSpeechTimeline("Some words to speak out loud for a while.");
  const ms = tl.syllables[1].start + tl.syllables[1].dur / 2;

  it("uses audio whenever audioLevel is given, even with text", () => {
    expect(mouthSource({ state: "speaking", audioLevel: 0.5, timeline: tl })).toBe("audio");
    expect(mouthSource({ state: "speaking", timeline: tl })).toBe("text");
    expect(mouthSource({ state: "speaking", timeline: EMPTY_TIMELINE })).toBe("none");
  });

  it("silent audio keeps the mouth closed although the text would open it", () => {
    expect(envelopeAt(tl, ms)).toBeGreaterThan(0.2);
    expect(mouthTarget({ state: "speaking", audioLevel: 0, timeline: tl, elapsedMs: ms })).toBe(0);
  });

  it("loud audio opens the mouth; loudness is clamped", () => {
    expect(mouthTarget({ state: "speaking", audioLevel: 0.8, timeline: EMPTY_TIMELINE, elapsedMs: 0 })).toBeGreaterThan(0.7);
    expect(audioToMouth(5)).toBe(1);
    expect(audioToMouth(-1)).toBe(0);
    expect(audioToMouth(Number.NaN)).toBe(0);
    expect(audioToMouth(0.3)).toBeLessThan(audioToMouth(0.6));
  });

  it("gestures follow the audio clock when audio drives the mouth", () => {
    const seen = new Set(Array.from({ length: 20 }, (_, i) => gestureAt({ state: "speaking", audioLevel: 0.5, timeline: tl, elapsedMs: i * 1000 })));
    expect(seen.has("open_palm")).toBe(true);
    expect(seen.has("rest")).toBe(true);
  });
});

describe("smoothing with a capped dt", () => {
  it("caps dt", () => {
    expect(capDt(10)).toBe(MAX_DT);
    expect(capDt(0.01)).toBe(0.01);
    expect(capDt(-1)).toBe(0);
    expect(capDt(Number.NaN)).toBe(0);
  });

  it("a long frame moves no further than one capped step (no snapping)", () => {
    expect(smoothTo(0, 1, 6, 10)).toBe(smoothTo(0, 1, 6, MAX_DT));
    expect(smoothTo(0, 1, 6, 10)).toBeLessThan(0.3);
  });

  it("never overshoots and converges", () => {
    let v = 0;
    for (let i = 0; i < 400; i++) {
      v = smoothTo(v, 1, 8, 1 / 60);
      expect(v).toBeLessThanOrEqual(1);
    }
    expect(v).toBeGreaterThan(0.999);
    expect(smoothTo(1, 0, 8, 1 / 60)).toBeGreaterThanOrEqual(0);
  });

  it("smooths every pose field, capped the same way", () => {
    const a = targetPose({ state: "idle", t: 0 });
    const b = targetPose({ state: "speaking", t: 0, gesture: "open_palm" });
    expect(smoothPose(a, b, 5)).toEqual(smoothPose(a, b, MAX_DT));
    const mid = smoothPose(a, b, 1 / 60);
    expect(mid.armR.elbow).toBeGreaterThan(a.armR.elbow);
    expect(mid.armR.elbow).toBeLessThan(b.armR.elbow);
  });
});

describe("expressions: only friendly faces exist", () => {
  const NEGATIVE = /frown|sad|angry|anger|disapprov|disappoint|concern|worr|surpris|shock|disgust|fear|annoy|stern|skeptic|doubt|confus|bored|upset|cry|scowl|grimace|smirk/i;

  it("the set is exactly neutral, warm smile, curious and thoughtful", () => {
    expect([...EXPRESSIONS].sort()).toEqual(["curious", "neutral", "thoughtful", "warm"]);
    expect(Object.keys(EXPRESSION_FACE).sort()).toEqual([...EXPRESSIONS].sort());
  });

  it("fails if a negative expression is added", () => {
    for (const name of [...EXPRESSIONS, ...Object.keys(EXPRESSION_FACE)]) expect(name).not.toMatch(NEGATIVE);
  });

  it("every parameter stays in its friendly range (no down-turned mouth, no lowered brows, no wide eyes)", () => {
    for (const face of Object.values(EXPRESSION_FACE)) {
      for (const [key, [lo, hi]] of Object.entries(FACE_LIMITS)) {
        const v = face[key as keyof typeof face];
        expect(v).toBeGreaterThanOrEqual(lo);
        expect(v).toBeLessThanOrEqual(hi);
      }
      expect(face.smile).toBeGreaterThan(0);
    }
    for (const [lo] of Object.values(FACE_LIMITS)) expect(lo).toBe(0);
  });

  it("is chosen by state only, always from the allowed set", () => {
    for (const s of INTERVIEWER_STATES) expect(isExpression(expressionForState(s))).toBe(true);
    expect(isExpression("frown")).toBe(false);
    // Poses only ever carry an allowed face, at any time.
    for (const s of INTERVIEWER_STATES) {
      const p = targetPose({ state: s, t: 9 });
      expect(p.smile).toBeGreaterThan(0);
      expect(p.browRaise).toBeGreaterThanOrEqual(0);
    }
  });
});

describe("reduced motion", () => {
  it("is one calm static pose for every state and time: no head movement, no gestures, a slow breath", () => {
    const ref = reducedMotionPose();
    for (const state of INTERVIEWER_STATES) {
      for (const t of [0, 1.3, 7, 42]) {
        for (const gesture of GESTURES) expect(targetPose({ state, t, gesture, reducedMotion: true })).toEqual(ref);
      }
    }
    expect(ref.headPitch).toBe(0);
    expect(ref.headYaw).toBe(0);
    expect(ref.gazeX).toBe(0);
    expect(ref.armR).toEqual(ARM_REST);
    expect(ref.armL).toEqual(ARM_REST);
    expect(ref.breathRate).toBeLessThan(targetPose({ state: "idle", t: 0 }).breathRate);
  });

  it("keeps the mouth still and the hands at rest", () => {
    const tl = buildSpeechTimeline("Words that would otherwise move the mouth.");
    for (let ms = 0; ms < tl.total; ms += 40) {
      expect(mouthTarget({ state: "speaking", timeline: tl, elapsedMs: ms, reducedMotion: true })).toBe(0);
      expect(mouthTarget({ state: "speaking", audioLevel: 0.9, timeline: tl, elapsedMs: ms, reducedMotion: true })).toBe(0);
      expect(gestureAt({ state: "speaking", timeline: tl, elapsedMs: ms, reducedMotion: true })).toBe("rest");
    }
  });
});

describe("fallback to the orb", () => {
  it("chooses the orb when the flag is off, WebGL is missing, or the avatar failed", () => {
    expect(chooseStageMode({ enabled: false, webgl: true, failed: false })).toBe("orb");
    expect(chooseStageMode({ enabled: true, webgl: false, failed: false })).toBe("orb");
    expect(chooseStageMode({ enabled: true, webgl: true, failed: true })).toBe("orb");
    expect(chooseStageMode({ enabled: true, webgl: true, failed: false })).toBe("avatar");
    expect(chooseStageMode({ enabled: true, webgl: null, failed: false })).toBe("avatar"); // still checking
  });

  it("detects missing WebGL without throwing", () => {
    const canvas = (ctx: unknown) => ({ getContext: () => ctx }) as unknown as HTMLCanvasElement;
    expect(hasWebGL(() => null)).toBe(false);
    expect(hasWebGL(() => canvas(null))).toBe(false);
    expect(
      hasWebGL(() => {
        throw new Error("blocked");
      }),
    ).toBe(false);
    expect(hasWebGL(() => ({ getContext: () => { throw new Error("no gl"); } }) as unknown as HTMLCanvasElement)).toBe(false);
    expect(hasWebGL(() => canvas({ getExtension: () => null }))).toBe(true);
    expect(hasWebGL(() => canvas({ getExtension: () => ({ loseContext() {} }) }))).toBe(true);
  });

  it("reads the flag", () => {
    expect(avatarFlagOn("on")).toBe(true);
    expect(avatarFlagOn("TRUE")).toBe(true);
    expect(avatarFlagOn("off")).toBe(false);
    expect(avatarFlagOn("0")).toBe(false);
    expect(avatarFlagOn(undefined)).toBe(AVATAR_DEFAULT_ON);
    expect(avatarFlagOn("maybe")).toBe(AVATAR_DEFAULT_ON);
  });
});

describe("AvatarConfig", () => {
  it("brand colors match the CSS design tokens", () => {
    const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");
    const token = (name: string) => css.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`))?.[1]?.toLowerCase();
    expect(BRAND.paper).toBe(token("paper"));
    expect(BRAND.ink).toBe(token("ink"));
    expect(BRAND.coral).toBe(token("coral"));
    expect(BRAND.sage).toBe(token("sage"));
    expect(BRAND.stone).toBe(token("stone"));
    expect(BRAND.sageInk).toBe(token("sage-ink"));
    expect(BRAND.coralInk).toBe(token("coral-ink"));
  });

  it("defaults use the brand: ink blazer, coral detail, paper blouse", () => {
    expect(DEFAULT_AVATAR.outfit.blazer).toBe(BRAND.ink);
    expect(DEFAULT_AVATAR.outfit.accent).toBe(BRAND.coral);
    expect(DEFAULT_AVATAR.outfit.blouse).toBe(BRAND.paper);
    expect(HAIR_STYLES).toContain(DEFAULT_AVATAR.hairStyle);
  });

  it("merges partial configs", () => {
    const c = resolveAvatarConfig({ hairStyle: "bun", outfit: { accent: "#000000" } });
    expect(c.hairStyle).toBe("bun");
    expect(c.outfit.accent).toBe("#000000");
    expect(c.outfit.blazer).toBe(DEFAULT_AVATAR.outfit.blazer);
    expect(resolveAvatarConfig()).toBe(DEFAULT_AVATAR);
  });
});
