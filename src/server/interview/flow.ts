// Pure helpers for the interview flow: answer classification, fixed interviewer messages, pacing and
// core question selection. Messages follow the candidate experience rules: neutral, no judgment,
// no quoting back, and never any mention of time limits.
import { z } from "zod";
import { getQuestions, pickQuestions, type Level, type Question } from "@/ai-screening";

// ---------- Interview shape ----------

/** Pseudo question id for the unscored intro stage. */
export const INTRO_QUESTION_ID = "intro";
/** Scored core questions per interview: 4 from the bank + 4 tailored (fewer only if a track runs out). */
export const CORE_QUESTIONS = 8;
export const BANK_CORE_QUESTIONS = 4;
export const GENERATED_CORE_QUESTIONS = 4;
/** An intro answer shorter than this gets (at most) one follow-up. */
export const VAGUE_INTRO_WORDS = 20;
/** Kept for reference: phase 4 re-asked answers under this many words; the brain now reads short answers. */
export const MIN_ANSWER_WORDS = 3;
/** Clarification requests are short; longer text is treated as an answer. */
const MAX_CLARIFICATION_WORDS = 12;

// ---------- Timing (internal only; never shown to the candidate) ----------

export interface Timing {
  /** Idle longer than this -> the interview becomes abandoned (INACTIVITY_LIMIT_MINUTES). */
  inactivityLimitMs: number;
  /** A question running longer than this wraps up after the next answer (QUESTION_SOFT_LIMIT_MINUTES). */
  questionSoftLimitMs: number;
  /** From started_at: finish the current question, then close. */
  wrapUpAfterMs: number;
  /** From started_at: close after the candidate's next answer. */
  hardStopAfterMs: number;
}

const MINUTE = 60_000;
export const DEFAULT_TIMING: Timing = Object.freeze({
  inactivityLimitMs: 15 * MINUTE,
  questionSoftLimitMs: 5 * MINUTE,
  wrapUpAfterMs: 40 * MINUTE,
  hardStopAfterMs: 45 * MINUTE,
});

const minutesVar = (fallback: number) =>
  z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? undefined : v), z.coerce.number().int().min(1).max(24 * 60).default(fallback));

const TimingEnvSchema = z.object({
  INACTIVITY_LIMIT_MINUTES: minutesVar(15),
  QUESTION_SOFT_LIMIT_MINUTES: minutesVar(5),
});

/** Timing from env, with defaults. An invalid value falls back to the default instead of breaking the flow. */
export function timingFromEnv(env: Record<string, string | undefined> = process.env): Timing {
  const parsed = TimingEnvSchema.safeParse(env);
  const v = parsed.success ? parsed.data : { INACTIVITY_LIMIT_MINUTES: 15, QUESTION_SOFT_LIMIT_MINUTES: 5 };
  return { ...DEFAULT_TIMING, inactivityLimitMs: v.INACTIVITY_LIMIT_MINUTES * MINUTE, questionSoftLimitMs: v.QUESTION_SOFT_LIMIT_MINUTES * MINUTE };
}

export interface Pacing {
  /** Past the wrap-up point: when the current question finishes, close the interview. */
  wrapUp: boolean;
  /** Past the hard stop: close the interview after this answer. */
  hardStop: boolean;
  /** The current question ran past its soft cap: wrap it up after this answer. */
  softCap: boolean;
}

export function pacing(now: Date, startedAt: Date, questionStartedAt: Date, timing: Timing): Pacing {
  const elapsed = now.getTime() - startedAt.getTime();
  return {
    wrapUp: elapsed >= timing.wrapUpAfterMs,
    hardStop: elapsed >= timing.hardStopAfterMs,
    softCap: now.getTime() - questionStartedAt.getTime() > timing.questionSoftLimitMs,
  };
}

export function isIdle(lastActivityAt: Date, now: Date, timing: Timing): boolean {
  return now.getTime() - lastActivityAt.getTime() > timing.inactivityLimitMs;
}

// ---------- Classification ----------

/**
 * repeat / moment: fixed repair paths. empty: nothing came through (an empty or garbled spoken answer,
 * or an empty typed one). Everything else, however short, goes to the brain.
 */
export type AnswerClass = "repeat" | "moment" | "empty" | "answer";

const REPEAT =
  /\b(repeat|say (that|it) again|rephrase|reword|what was the question|what('| i)s the question|didn'?t (catch|hear|get|understand) (that|it|the question)|come again|pardon)\b|^\W*(sorry|what|huh|pardon|excuse me)\W*$/i;
const MOMENT =
  /\b(give me (a|one) (moment|minute|min|second|sec)|(one|a|just a) (moment|minute|min|second|sec)|let me think|need (a|some) (moment|minute|time|second)|hold on|bear with me|wait a (moment|minute|second|sec))\b/i;

/** A request to hear the question again, inside a longer sentence. */
const POLITE_REPEAT = /\b(could|can|would) you (please )?((repeat|say) (that|it|this|the question)\b|rephrase\b)/i;
const MAX_POLITE_REPEAT_WORDS = 30;

export function wordCount(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

export function classifyAnswer(text: string): AnswerClass {
  const words = wordCount(text);
  if (words > 0 && words <= MAX_CLARIFICATION_WORDS) {
    if (REPEAT.test(text)) return "repeat";
    if (MOMENT.test(text)) return "moment";
  }
  // A longer, polite request to hear it again ("Um, could you please repeat that part about the
  // serializers? I want to be sure I understand."): still a repeat when it asks, not an answer.
  if (words > MAX_CLARIFICATION_WORDS && words <= MAX_POLITE_REPEAT_WORDS && text.includes("?") && POLITE_REPEAT.test(text)) return "repeat";
  if (words === 0 || !/[\p{L}\p{N}]/u.test(text)) return "empty";
  return "answer";
}

// ---------- Fixed messages ----------
// The text lives in ./messages.ts (no imports, so `npm run voice:build` can read it to pre-generate audio).

export {
  ACKS,
  acknowledgement,
  BRIDGES,
  bridge,
  INTRO_TEXT,
  INTRO_FOLLOWUP_TEXT,
  CORE_START_BRIDGE,
  coreStartMessage,
  nextQuestionMessage,
  WRAP_UP_BRIDGE,
  WRAP_UP_BRIDGES,
  wrapUpBridge,
  wrapUpMessage,
  CANDIDATE_QUESTIONS_TEXT,
  CLOSING_TEXT,
  closingMessage,
  ENDED_TEXT,
  MOMENT_TEXT,
  momentMessage,
  DIDNT_CATCH,
  didntCatchMessage,
  typedEmptyMessage,
  REPHRASE_OPENERS,
  rephraseOpener,
  repeatMessage,
  reaskMessage,
  followUpFallbackMessage,
  CLARIFY_FALLBACK_TEXT,
  clarifyFallbackMessage,
  BOUNDARY_TEXT,
  ANYTHING_ELSE_TEXT,
  HIRING_TEAM_TEXT,
  BOUNDARY_END_TEXT,
  PAUSE_END_TEXT,
} from "./messages";

// ---------- Core question selection ----------

const LEVEL_ORDER: Level[] = ["intern", "junior", "mid", "senior"];

/** Levels ordered by distance from `level` (same level first, then the lower neighbour, then higher). */
export function levelsByDistance(level: Level): Level[] {
  const i = LEVEL_ORDER.indexOf(level);
  return [...LEVEL_ORDER].sort((a, b) => {
    const da = Math.abs(LEVEL_ORDER.indexOf(a) - i);
    const db = Math.abs(LEVEL_ORDER.indexOf(b) - i);
    return da - db || LEVEL_ORDER.indexOf(a) - LEVEL_ORDER.indexOf(b);
  });
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** How many of the candidate's stack terms appear in the question text or key points. */
export function stackRelevance(question: Pick<Question, "text" | "keyPoints">, stack: string[]): number {
  const haystack = `${question.text}\n${question.keyPoints.join("\n")}`.toLowerCase();
  let score = 0;
  for (const raw of stack) {
    const term = raw.trim().toLowerCase();
    if (term.length < 2) continue;
    if (new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(term)}(?![\\p{L}\\p{N}])`, "u").test(haystack)) score += 1;
  }
  return score;
}

/**
 * Bank questions for the core: the candidate's level first (borrowing from the nearest levels only when
 * the level runs out). Within a level, questions relevant to the stack come first; ties keep the seeded order.
 */
export function pickBankQuestions(trackId: string, level: Level, count: number, seed: string, stack: string[]): Question[] {
  const out: Question[] = [];
  for (const l of levelsByDistance(level)) {
    if (out.length >= count) break;
    const seeded = pickQuestions(trackId, l, getQuestions(trackId, l).length, seed);
    const ranked = seeded
      .map((q, i) => ({ q, i, r: stackRelevance(q, stack) }))
      .sort((a, b) => b.r - a.r || a.i - b.i)
      .map((x) => x.q);
    out.push(...ranked.slice(0, count - out.length));
  }
  return out;
}

/** Bank and tailored questions alternated (bank first); leftovers keep their order at the end. */
export function interleave<T>(bank: T[], generated: T[]): T[] {
  const out: T[] = [];
  for (let i = 0; i < Math.max(bank.length, generated.length); i++) {
    if (i < bank.length) out.push(bank[i]);
    if (i < generated.length) out.push(generated[i]);
  }
  return out;
}
