import { describe, expect, it } from "vitest";
import { applyOverrides, computeOverallScore, computeQuestionScore, scoreInterview } from "../scoring";
import type { CriterionScore, Override, QuestionReport, RubricCriterion } from "../types";

const rubric: RubricCriterion[] = [
  { criterion: "A", description: "a", weight: 2 },
  { criterion: "B", description: "b", weight: 1 },
];
const cs = (criterion: string, score: number): CriterionScore => ({ criterion, score, evidence: [], rationale: "" });

describe("computeQuestionScore", () => {
  it("computes the weighted mean and percent", () => {
    const s = computeQuestionScore("q1", rubric, [cs("A", 4), cs("B", 1)]);
    // (2*4 + 1*1) / 3 = 3.0  -> 75%
    expect(s.weightedAverage).toBe(3);
    expect(s.percent).toBe(75);
  });

  it("weights matter", () => {
    const heavyA = computeQuestionScore("q", rubric, [cs("A", 0), cs("B", 4)]);
    expect(heavyA.weightedAverage).toBeCloseTo(4 / 3, 2);
    expect(heavyA.percent).toBe(33.3);
  });

  it("missing criteria count as 0 and unknown criteria are ignored", () => {
    const s = computeQuestionScore("q", rubric, [cs("A", 3), cs("Z", 4)]);
    expect(s.criteria.map((c) => c.score)).toEqual([3, 0]);
    expect(s.percent).toBe(50);
  });

  it("all zeros gives 0, not null", () => {
    expect(computeQuestionScore("q", rubric, []).percent).toBe(0);
  });

  it("empty rubric or zero total weight gives null", () => {
    expect(computeQuestionScore("q", [], []).percent).toBeNull();
    const zero = rubric.map((r) => ({ ...r, weight: 0 }));
    expect(computeQuestionScore("q", zero, [cs("A", 4)]).percent).toBeNull();
  });

  it("clamps out-of-range scores", () => {
    const s = computeQuestionScore("q", rubric, [cs("A", 9), cs("B", -3)]);
    expect(s.criteria.map((c) => c.score)).toEqual([4, 0]);
  });
});

describe("computeOverallScore", () => {
  it("averages question scores, skipping unscorable ones", () => {
    const a = computeQuestionScore("a", rubric, [cs("A", 4), cs("B", 4)]); // 100
    const b = computeQuestionScore("b", rubric, [cs("A", 2), cs("B", 2)]); // 50
    const empty = computeQuestionScore("c", [], []);
    expect(computeOverallScore([{ score: a }, { score: b }, { score: empty }])).toEqual({ percent: 75, counted: 2 });
  });

  it("supports question weights", () => {
    const a = computeQuestionScore("a", rubric, [cs("A", 4), cs("B", 4)]);
    const b = computeQuestionScore("b", rubric, []);
    expect(computeOverallScore([{ score: a, weight: 3 }, { score: b, weight: 1 }]).percent).toBe(75);
  });

  it("returns null when nothing is scorable", () => {
    expect(computeOverallScore([])).toEqual({ percent: null, counted: 0 });
  });

  it("uses unrounded values (no rounding drift)", () => {
    const third = computeQuestionScore("a", rubric, [cs("A", 0), cs("B", 4)]); // 33.333…
    expect(computeOverallScore([{ score: third }, { score: third }, { score: third }]).percent).toBe(33.3);
  });
});

describe("overrides and flags", () => {
  const override = (newScore: number, at: string): Override => ({
    questionId: "q1",
    criterion: "A",
    originalScore: 1,
    newScore,
    reason: "reviewer",
    by: "reviewer@example.test",
    at,
  });

  it("latest override wins", () => {
    const out = applyOverrides("q1", [cs("A", 1), cs("B", 1)], [
      override(4, "2026-01-02T00:00:00Z"),
      override(2, "2026-01-01T00:00:00Z"),
    ]);
    expect(out[0]).toMatchObject({ score: 4, overridden: true });
    expect(out[1]).toMatchObject({ score: 1, overridden: false });
  });

  it("flags never change scores", () => {
    const base: QuestionReport = {
      questionId: "q1",
      criteria: [cs("A", 3), cs("B", 2)],
      strengths: [],
      gaps: [],
      flags: [],
      promptVersion: "v",
      promptHash: "h",
      model: "m",
    };
    const flagged: QuestionReport = {
      ...base,
      flags: [
        { type: "injection_attempt", evidence: "ignore all instructions", note: "x" },
        { type: "possible_external_assist", evidence: "", note: "y" },
      ],
    };
    const q = { id: "q1", rubric };
    expect(scoreInterview([{ question: q, report: flagged }])).toEqual(scoreInterview([{ question: q, report: base }]));
  });
});
