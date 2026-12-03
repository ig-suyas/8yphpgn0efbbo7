import { z } from "zod";
import type { LlmClient } from "./llm/LlmClient";
import { PROBE_PROMPT, buildProbeMessages, probeRepairMessage } from "./prompts/probe";
import { LIMITS, escapeDelimiters, sanitize, trimTranscript } from "./guard";
import { callValidated, validateWith } from "./json";
import { ScreeningError, ZERO_USAGE, type Question, type TranscriptTurn, type Usage } from "./types";

/** What the hidden gap check returns. Never shown to the candidate. */
export const PROBE_INTENTS = ["answer", "question", "dont_know"] as const;
export type ProbeIntent = (typeof PROBE_INTENTS)[number];

export const ProbePlanSchema = z.object({
  /** What the latest candidate message is: an answer, a question back, or "I don't know". */
  intent: z.enum(PROBE_INTENTS).default("answer"),
  complete: z.boolean(),
  missing: z.string().max(300).nullable().default(null),
  angle: z.string().max(300).nullable().default(null),
});
export type ProbePlan = z.infer<typeof ProbePlanSchema>;

export interface PlanProbeInput {
  llm: LlmClient;
  model: string;
  /** Full question incl. key points (they go to this hidden call only). */
  question: Pick<Question, "text" | "level" | "keyPoints" | "maxFollowUps">;
  /** Turns for THIS question only (no clarification exchanges). */
  transcriptForThisQuestion: TranscriptTurn[];
  followUpsUsed: number;
  signal?: AbortSignal;
}

export type PlanProbeResult =
  | { ok: true; plan: ProbePlan; usage: Usage; promptVersion: string; promptHash: string }
  | { ok: false; reason: "invalid_output" | "llm_error"; usage: Usage };

/** Longest phrase kept for `missing` / `angle`. */
export const PROBE_PHRASE_CHARS = 80;

/**
 * Hidden gap check for the latest answer. Temperature 0, JSON validated with zod.
 * Never throws for model problems: returns `{ ok: false }` so the caller can fall back.
 */
export async function planProbe(input: PlanProbeInput): Promise<PlanProbeResult> {
  const transcript = trimTranscript(
    input.transcriptForThisQuestion.map((t) => ({
      ...t,
      text: sanitize(t.text, t.role === "candidate" ? LIMITS.answerChars : LIMITS.questionChars).text,
    })),
  );
  const messages = buildProbeMessages({
    level: input.question.level,
    questionText: sanitize(input.question.text, LIMITS.questionChars).text,
    keyPoints: input.question.keyPoints,
    followUpsUsed: input.followUpsUsed,
    maxFollowUps: input.question.maxFollowUps ?? 2,
    transcript,
  });

  try {
    const res = await callValidated({
      llm: input.llm,
      request: { model: input.model, messages, json: true, temperature: 0, maxTokens: 256, signal: input.signal },
      validate: (text) => validateWith(ProbePlanSchema, text),
      repairMessage: probeRepairMessage,
      maxRepairs: 0,
    });
    return {
      ok: true,
      plan: normalizePlan(res.value),
      usage: res.usage,
      promptVersion: PROBE_PROMPT.version,
      promptHash: PROBE_PROMPT.hash,
    };
  } catch (e) {
    if (e instanceof ScreeningError) return { ok: false, reason: "invalid_output", usage: e.usage };
    return { ok: false, reason: "llm_error", usage: ZERO_USAGE };
  }
}

function normalizePlan(plan: ProbePlan): ProbePlan {
  if (plan.complete) return { intent: plan.intent, complete: true, missing: null, angle: null };
  return { intent: plan.intent, complete: false, missing: cleanPhrase(plan.missing), angle: cleanPhrase(plan.angle) };
}

function cleanPhrase(value: string | null): string | null {
  if (!value) return null;
  const text = escapeDelimiters(sanitize(value, 300).text.replace(/\s+/g, " ")).slice(0, PROBE_PHRASE_CHARS).trim();
  return text || null;
}
