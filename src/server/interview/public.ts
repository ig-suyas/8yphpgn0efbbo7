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

/** Client-measured latency of the previous reply (admin-only, advisory). Bounded numbers only. */
const ms = z.number().int().min(0).max(10 * 60_000);
export const ReplyTimingSchema = z.strictObject({
  /** The candidate's real end of speech -> the turn end was detected (the silence the listener needed). */
  endDetectMs: ms.optional(),
  /** All "endTo..." times are measured from the candidate's real end of speech. */
  endToBackchannelMs: ms.optional(),
  endToReplyStartMs: ms.optional(),
  endToReplyEndMs: ms.optional(),
  maxGapMs: ms.optional(),
  sentences: z.number().int().min(0).max(50).optional(),
  engines: z.array(z.enum(["clip", "kokoro", "browser", "fallback_clip", "text"])).max(50).optional(),
  fallbacks: z.number().int().min(0).max(50).optional(),
  autoCaption: z.boolean().optional(),
});

export const AnswerBodySchema = z.strictObject({
  idempotencyKey: z.string().regex(/^[A-Za-z0-9_-]{8,100}$/),
  /** Empty is allowed (it gets a gentle re-ask). Longer than the scorer limit is truncated and flagged. */
  text: z.string().max(ANSWER_MAX_CHARS),
  /** Advisory integrity data (admin-only once stored). Optional: an answer is never refused for missing it. */
  signals: RawSignalsSchema.optional(),
  /** How the previous reply played (admin-only latency view). */
  replyTiming: ReplyTimingSchema.optional(),
});
export type AnswerBody = z.infer<typeof AnswerBodySchema>;

export const InterviewIdSchema = z.uuid();

// ---------- Streamed replies (Accept: application/x-ndjson) ----------
// One JSON object per line: "say" for each sentence as soon as it is ready (the voice starts on the
// first), then "turn" with the usual candidate turn, or "error" if it failed after speaking began.

export const NDJSON = "application/x-ndjson";

export const SayEventSchema = z.strictObject({
  type: z.literal("say"),
  text: z.string().min(1).max(2_000),
  /** Say it a little slower (the rephrase after "can you repeat that?"). */
  slow: z.literal(true).optional(),
});
export const TurnEventSchema = z.strictObject({ type: z.literal("turn"), turn: CandidateTurnSchema });
export const ErrorEventSchema = z.strictObject({
  type: z.literal("error"),
  problem: z.strictObject({ status: z.number().int(), code: z.string(), title: z.string(), detail: z.string().optional(), requestId: z.string().optional() }),
});
export const StreamEventSchema = z.discriminatedUnion("type", [SayEventSchema, TurnEventSchema, ErrorEventSchema]);
export type StreamEvent = z.infer<typeof StreamEventSchema>;

/** Field names a stream event may add on top of CANDIDATE_RESPONSE_FIELDS. */
export const STREAM_EVENT_FIELDS = ["type", "text", "slow", "turn", "problem", "code", "title", "detail", "requestId"] as const;

/**
 * Reply to one chunk of a spoken answer: received, plus a hint about how the chunk ended so the
 * browser can wait longer after a trailing "and" or "um". Never the transcript.
 */
export const ChunkAckSchema = z.strictObject({ received: z.literal(true), tail: z.enum(["complete", "trailing", "question", "none"]) });
export type ChunkAck = z.infer<typeof ChunkAckSchema>;

export const MAX_START_BYTES = 64 * 1024;
export const MAX_ANSWER_BYTES = 32 * 1024;
