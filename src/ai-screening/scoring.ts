import type { CriterionScore, Override, Question, QuestionReport, RubricCriterion } from "./types";

/**
 * Deterministic aggregation. The model never computes totals; everything here is plain code.
 * Flags are deliberately not an input: a flag can never change a score.
 */

export const MAX_CRITERION_SCORE = 4;

export interface CriterionResult {
  criterion: string;
  weight: number;
  score: number;
  overridden: boolean;
}

export interface QuestionScore {
  questionId: string;
  criteria: CriterionResult[];
  /** Weighted mean of criterion scores on the 0-4 scale, or null when nothing is scorable. */
  weightedAverage: number | null;
  /** 0-100, rounded to 1 decimal, or null when nothing is scorable. */
  percent: number | null;
}

export interface OverallScore {
  /** 0-100, rounded to 1 decimal, or null when no question is scorable. */
  percent: number | null;
  /** Questions that contributed. */
  counted: number;
}

/** Apply overrides (latest `at` wins per criterion) to a report's criterion scores. */
export function applyOverrides(
  questionId: string,
  criteria: CriterionScore[],
  overrides: Override[],
): (CriterionScore & { overridden: boolean })[] {
  const latest = new Map<string, Override>();
  for (const o of overrides) {
    if (o.questionId !== questionId) continue;
    const prev = latest.get(o.criterion);
    if (!prev || toTime(o.at) >= toTime(prev.at)) latest.set(o.criterion, o);
  }
  return criteria.map((c) => {
    const o = latest.get(c.criterion);
    return o ? { ...c, score: o.newScore, overridden: true } : { ...c, overridden: false };
  });
}

/**
 * Per-question score: sum(weight * score) / sum(weight), over the rubric.
 * A rubric criterion with no score counts as 0. Scores outside the rubric are ignored.
 */
export function computeQuestionScore(
  questionId: string,
  rubric: RubricCriterion[],
  criteria: (CriterionScore & { overridden?: boolean })[],
): QuestionScore {
  const byName = new Map(criteria.map((c) => [c.criterion, c]));
  const results: CriterionResult[] = rubric.map((r) => {
    const c = byName.get(r.criterion);
    return {
      criterion: r.criterion,
      weight: Math.max(0, r.weight),
      score: clamp(c?.score ?? 0),
      overridden: c?.overridden ?? false,
    };
  });
  const totalWeight = results.reduce((sum, r) => sum + r.weight, 0);
  if (totalWeight <= 0) return { questionId, criteria: results, weightedAverage: null, percent: null };

  const avg = results.reduce((sum, r) => sum + r.weight * r.score, 0) / totalWeight;
  return {
    questionId,
    criteria: results,
    weightedAverage: round(avg, 2),
    percent: round((avg / MAX_CRITERION_SCORE) * 100, 1),
  };
}

/** Overall score: weighted mean of question percents (default weight 1). Unscorable questions are skipped. */
export function computeOverallScore(items: { score: QuestionScore; weight?: number }[]): OverallScore {
  let weighted = 0;
  let total = 0;
  let counted = 0;
  for (const { score, weight = 1 } of items) {
    if (score.weightedAverage === null || score.percent === null || weight <= 0) continue;
    // Use the unrounded ratio so rounding does not drift across questions.
    const exact = exactRatio(score);
    weighted += weight * exact;
    total += weight;
    counted++;
  }
  if (total === 0) return { percent: null, counted: 0 };
  return { percent: round((weighted / total) * 100, 1), counted };
}

/** Convenience: score a whole interview from its reports, with optional human overrides. */
export function scoreInterview(
  items: { question: Pick<Question, "id" | "rubric">; report: QuestionReport; weight?: number }[],
  overrides: Override[] = [],
): { questions: QuestionScore[]; overall: OverallScore } {
  const questions = items.map(({ question, report }) =>
    computeQuestionScore(question.id, question.rubric, applyOverrides(question.id, report.criteria, overrides)),
  );
  const overall = computeOverallScore(questions.map((score, i) => ({ score, weight: items[i].weight })));
  return { questions, overall };
}

function exactRatio(score: QuestionScore): number {
  const total = score.criteria.reduce((s, c) => s + c.weight, 0);
  return score.criteria.reduce((s, c) => s + c.weight * c.score, 0) / total / MAX_CRITERION_SCORE;
}

function clamp(score: number): number {
  if (!Number.isFinite(score)) return 0;
  return Math.min(MAX_CRITERION_SCORE, Math.max(0, score));
}

function round(n: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

function toTime(iso: string): number {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? 0 : t;
}
