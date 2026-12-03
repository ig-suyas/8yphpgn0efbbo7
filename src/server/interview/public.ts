// Candidate-facing response shapes. Strict schemas: every response is parsed through them before it
// is sent, so scores, flags, rubric, key points, gap-check output, integrity signals or transcript
// history can never leak.
import { z } from "zod";
import { LevelSchema } from "@/ai-screening";
import { RawSignalsSchema } from "@/lib/integrity";

/** current is 0 during the intro (not a numbered question), then 1..total. */
export const ProgressSchema = z.strictObject({
  current: z.number().int().min(0),
  total: z.number().int().min(1),
});

/** Returned by start, answer, and inside GET current. */
export const CandidateTurnSchema = z.strictObject({
  interviewId: z.uuid(),
  status: z.enum(["in_progress", "completed", "abandoned"]),
  /** The interviewer's current message only. Never a history. */
  message: z.string(),
  progress: ProgressSchema,
  done: z.boolean(),
});
export type CandidateTurn = z.infer<typeof CandidateTurnSchema>;

export const CandidateCurrentSchema = z.strictObject({
  interview: CandidateTurnSchema.nullable(),
});
export type CandidateCurrent = z.infer<typeof CandidateCurrentSchema>;

/** Every field name a candidate-facing response may contain. */
export const CANDIDATE_RESPONSE_FIELDS = [
  "interview",
  "interviewId",
  "status",
  "message",
  "progress",
  "current",
  "total",
  "done",
] as const;

// ---------- Request bodies ----------

export const StartBodySchema = z.strictObject({
  trackId: z.string().min(1).max(40),
  level: LevelSchema,
  resumeText: z.string().max(12_000).optional(),
});
export type StartBody = z.infer<typeof StartBodySchema>;

/** Longest answer text (typed, or transcribed from voice). */
export const ANSWER_MAX_CHARS = 6_000;

export const AnswerBodySchema = z.strictObject({
  idempotencyKey: z.string().regex(/^[A-Za-z0-9_-]{8,100}$/),
  /** Empty is allowed (it gets a gentle re-ask). Longer than the scorer limit is truncated and flagged. */
  text: z.string().max(ANSWER_MAX_CHARS),
  /** Advisory integrity data (admin-only once stored). Optional: an answer is never refused for missing it. */
  signals: RawSignalsSchema.optional(),
});
export type AnswerBody = z.infer<typeof AnswerBodySchema>;

export const InterviewIdSchema = z.uuid();

export const MAX_START_BYTES = 64 * 1024;
export const MAX_ANSWER_BYTES = 32 * 1024;
