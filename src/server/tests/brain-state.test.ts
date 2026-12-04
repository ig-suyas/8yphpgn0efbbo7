// Budget rules of the conversation brain (phase 8b): depth, time, coverage, comfort and adaptive
// difficulty. Pure functions. Fairness: they only change how much the interviewer probes.
import { describe, expect, it } from "vitest";
import {
  EMPTY_BRAIN_STATE,
  MAX_FOLLOW_UPS,
  USUAL_FOLLOW_UPS,
  MIN_CORE_COVERAGE,
  adaptDifficulty,
  brainStateOf,
  comfortAllowed,
  followUpBudget,
  plannedEnd,
  shouldSkip,
} from "@/server/interview/brain-state";

const MIN = 60_000;
const base = { index: 2, total: 8, wrapUpAfterMs: 40 * MIN, used: 0, qualities: [] };

describe("depth and time budget", () => {
  it("on schedule: two follow-ups usually, three only to dig into a specific claim", () => {
    const early = plannedEnd(2, 8, 40 * MIN) - 5 * MIN;
    const b = followUpBudget({ ...base, elapsedMs: early });
    expect(b.budget).toBe(USUAL_FOLLOW_UPS);
    expect(USUAL_FOLLOW_UPS).toBe(2);
    expect(b.note).toBe("On schedule. Usually one follow-up is enough.");
    expect(followUpBudget({ ...base, elapsedMs: early, claim: true }).budget).toBe(MAX_FOLLOW_UPS);
    expect(MAX_FOLLOW_UPS).toBe(3);
    // Nervous on this question: one gentle follow-up, then move on (a claim still earns its digging).
    expect(followUpBudget({ ...base, elapsedMs: early, nervous: true })).toMatchObject({ budget: 1, note: "They seem nervous here: one gentle follow-up at most, then move on." });
    expect(followUpBudget({ ...base, elapsedMs: early, nervous: true, claim: true }).budget).toBe(MAX_FOLLOW_UPS);
  });

  it("running behind allows one more; far behind means move on", () => {
    const end = plannedEnd(2, 8, 40 * MIN);
    expect(followUpBudget({ ...base, used: 1, elapsedMs: end + MIN }).budget).toBe(2);
    expect(followUpBudget({ ...base, used: 1, elapsedMs: end + 20 * MIN })).toMatchObject({ budget: 0, note: "Out of time for this question: move_on." });
  });

  it("does not over-probe a strong answer", () => {
    const early = plannedEnd(2, 8, 40 * MIN) - 5 * MIN;
    expect(followUpBudget({ ...base, elapsedMs: early, qualities: ["strong"] }).budget).toBe(1);
    expect(followUpBudget({ ...base, elapsedMs: early, used: 1, qualities: ["partial", "strong"] })).toMatchObject({ budget: 1, note: "The skill is clearly shown: move_on." });
  });

  it("the intro gets one follow-up", () => {
    expect(followUpBudget({ ...base, index: -1, elapsedMs: 0 }).budget).toBe(1);
  });
});

describe("skipping a tailored question (time budget, fairness)", () => {
  const skip = { nextId: "gen-x-3", nextText: "How would you cache the order history endpoint?", behindMs: 2 * MIN, askedCount: 5, remainingAfter: 2, strongTexts: ["Tell me how you would cache order history for a busy endpoint."] };

  it("skips only a tailored question overlapping a strong answer, when behind", () => {
    expect(shouldSkip(skip)).toBe(true);
  });

  it("never skips a bank question, never when on time, never below minimum coverage", () => {
    expect(shouldSkip({ ...skip, nextId: "be-junior-004" })).toBe(false);
    expect(shouldSkip({ ...skip, behindMs: 0 })).toBe(false);
    expect(shouldSkip({ ...skip, askedCount: MIN_CORE_COVERAGE - 3, remainingAfter: 2 })).toBe(false);
    expect(shouldSkip({ ...skip, strongTexts: ["Describe a time you disagreed with a teammate."] })).toBe(false);
  });
});

describe("comfort and difficulty", () => {
  it("at most one comfort line per two questions", () => {
    expect(comfortAllowed(EMPTY_BRAIN_STATE, 0)).toBe(true);
    const s = { ...brainStateOf(null), lastComfortIndex: 1 };
    expect(comfortAllowed(s, 2)).toBe(false);
    expect(comfortAllowed(s, 3)).toBe(true);
  });

  it("nudges difficulty up after strong answers and down after struggles, within -2..2", () => {
    expect(adaptDifficulty(0, "strong")).toBe(1);
    expect(adaptDifficulty(2, "strong")).toBe(2);
    expect(adaptDifficulty(0, "dont_know")).toBe(-1);
    expect(adaptDifficulty(-2, "blank")).toBe(-2);
    expect(adaptDifficulty(1, "partial")).toBe(1);
  });

  it("brainStateOf copies, so a turn never mutates the stored state", () => {
    const stored = brainStateOf(null);
    const next = brainStateOf(stored);
    next.notes.push({ at: "x", questionId: null, kind: "comfort", note: "n" });
    expect(stored.notes).toHaveLength(0);
  });
});
