import { z } from "zod";

// ---------- Question bank ----------

export const LevelSchema = z.enum(["intern", "junior", "mid", "senior"]);
export type Level = z.infer<typeof LevelSchema>;

export const RubricCriterionSchema = z.object({
  criterion: z.string().min(1),
  description: z.string().min(1),
  weight: z.number().nonnegative(),
});
export type RubricCriterion = z.infer<typeof RubricCriterionSchema>;

export const QuestionSchema = z.object({
  id: z.string().min(1),
  trackId: z.string().min(1),
  level: LevelSchema,
  text: z.string().min(1),
  rubric: z.array(RubricCriterionSchema).min(1),
  keyPoints: z.array(z.string().min(1)),
  followUps: z.array(z.string().min(1)),
  maxFollowUps: z.number().int().min(0).default(2),
  /** True for templates that must be filled from a resume (`fillResumeTemplate`) before asking. */
  requiresResume: z.boolean().default(false),
});
/** Parsed question (defaulted fields always present). */
export type Question = z.infer<typeof QuestionSchema>;

/** Written for one candidate from their own words (tailored, or a resume template filled from their CV). */
export const isTailoredQuestion = (q: { id: string; requiresResume: boolean }) => q.id.startsWith("gen-") || q.requiresResume;
/** Question as written in a bank file (defaulted fields optional). */
export type QuestionInput = z.input<typeof QuestionSchema>;

export const TrackSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  description: z.string().min(1),
  /** Disabled tracks are hidden from `listTracks()` unless asked for. */
  enabled: z.boolean().default(true),
});
/** Parsed track (enabled always present). */
export type Track = z.infer<typeof TrackSchema>;
/** Track as written in a bank file (enabled optional). */
export type TrackInput = z.input<typeof TrackSchema>;

// ---------- Interview ----------

export const TranscriptTurnSchema = z.object({
  role: z.enum(["interviewer", "candidate"]),
  text: z.string(),
  /** ISO 8601 timestamp */
  at: z.string().min(1),
});
export type TranscriptTurn = z.infer<typeof TranscriptTurnSchema>;

// ---------- Scoring ----------

export const CriterionScoreSchema = z.object({
  criterion: z.string().min(1),
  score: z.number().int().min(0).max(4),
  /** Verbatim quotes from the candidate's text. */
  evidence: z.array(z.string()),
  rationale: z.string(),
});
export type CriterionScore = z.infer<typeof CriterionScoreSchema>;

export const FlagTypeSchema = z.enum([
  "off_topic",
  "possible_external_assist",
  "injection_attempt",
  "other",
]);
export type FlagType = z.infer<typeof FlagTypeSchema>;

export const FlagSchema = z.object({
  type: FlagTypeSchema,
  evidence: z.string(),
  note: z.string(),
});
export type Flag = z.infer<typeof FlagSchema>;

export const QuestionReportSchema = z.object({
  questionId: z.string().min(1),
  criteria: z.array(CriterionScoreSchema),
  strengths: z.array(z.string()),
  gaps: z.array(z.string()),
  flags: z.array(FlagSchema),
  promptVersion: z.string(),
  promptHash: z.string(),
  model: z.string(),
});
export type QuestionReport = z.infer<typeof QuestionReportSchema>;

export const OverrideSchema = z.object({
  questionId: z.string().min(1),
  criterion: z.string().min(1),
  originalScore: z.number().int().min(0).max(4),
  newScore: z.number().int().min(0).max(4),
  reason: z.string().min(1),
  by: z.string().min(1),
  /** ISO 8601 timestamp */
  at: z.string().min(1),
});
export type Override = z.infer<typeof OverrideSchema>;

// ---------- Model output (what the scorer LLM must return) ----------

export const ScorerOutputSchema = z.object({
  criteria: z.array(CriterionScoreSchema),
  strengths: z.array(z.string()).default([]),
  gaps: z.array(z.string()).default([]),
  flags: z.array(FlagSchema).default([]),
});
export type ScorerOutput = z.infer<typeof ScorerOutputSchema>;

export const InterviewerOutputSchema = z.object({
  action: z.enum(["ask", "follow_up", "clarify", "close"]),
  message: z.string().min(1),
});
export type InterviewerOutput = z.infer<typeof InterviewerOutputSchema>;

// ---------- Usage ----------

export interface Usage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export const ZERO_USAGE: Usage = Object.freeze({
  promptTokens: 0,
  completionTokens: 0,
  totalTokens: 0,
});

export function addUsage(a: Usage, b: Usage): Usage {
  return {
    promptTokens: a.promptTokens + b.promptTokens,
    completionTokens: a.completionTokens + b.completionTokens,
    totalTokens: a.totalTokens + b.totalTokens,
  };
}

// ---------- Errors ----------

export type ScreeningErrorCode = "invalid_output" | "invalid_input";

/** Thrown when the model output stays invalid after the repair retry, or input is invalid. */
export class ScreeningError extends Error {
  readonly code: ScreeningErrorCode;
  readonly details?: string;
  /** Tokens spent before the failure. */
  readonly usage: Usage;

  constructor(code: ScreeningErrorCode, message: string, opts: { details?: string; usage?: Usage } = {}) {
    super(message);
    this.name = "ScreeningError";
    this.code = code;
    this.details = opts.details;
    this.usage = opts.usage ?? ZERO_USAGE;
  }
}
