// The conversation brain's running state and per-turn admin metadata, plus the pure budget rules
// (depth, time, coverage, comfort, adaptive difficulty). Type-only imports so drizzle-kit can read it.
//
// Fairness: every rule here only changes how much the interviewer PROBES. Bank questions are always
// asked; only a tailored question can be skipped, only when the skill was clearly shown and time is
// short, and never below MIN_CORE_COVERAGE asked questions. Nothing here is read by the scorer.
import type { AnswerQuality, BrainDecision } from "@/ai-screening";

export interface BrainNote {
  /** ISO time. */
  at: string;
  questionId: string | null;
  kind: "comfort" | "adaptation" | "skip" | "boundary" | "injection" | "sensitive";
  note: string;
}

export interface BrainState {
  /** Adaptive difficulty of follow-ups, -2 (eased) .. 2 (raised). Never told to the candidate. */
  difficulty: number;
  /** Core index where the last comfort line was used (-1 = intro), or null. */
  lastComfortIndex: number | null;
  /** Hostile turns so far (the second one ends the session). */
  strikes: number;
  /** Answer quality per question id, in order. */
  qualities: Record<string, AnswerQuality[]>;
  /** Repair requests so far (rotates the opener). */
  repairs: number;
  /** Tailored question ids skipped by the time budget (skill already shown). */
  skipped: string[];
  /** Advisory notes for the admin panel. They never change scores. */
  notes: BrainNote[];
  /** Question ids where the candidate made a specific claim worth digging into (allows a third follow-up). */
  claims: string[];
  /** Question ids where nervousness cues were noticed (one follow-up there, then move on gently). */
  nervous: string[];
}

export const EMPTY_BRAIN_STATE: BrainState = Object.freeze({
  difficulty: 0,
  lastComfortIndex: null,
  strikes: 0,
  qualities: {},
  repairs: 0,
  skipped: [],
  notes: [],
  claims: [],
  nervous: [],
}) as BrainState;

export const brainStateOf = (s: BrainState | null | undefined): BrainState => ({
  ...EMPTY_BRAIN_STATE,
  ...(s ?? {}),
  qualities: { ...(s?.qualities ?? {}) },
  skipped: [...(s?.skipped ?? [])],
  notes: [...(s?.notes ?? [])],
  claims: [...(s?.claims ?? [])],
  nervous: [...(s?.nervous ?? [])],
});

/** Client-measured latency of one interviewer reply (advisory, admin-only). */
export interface ReplyTiming {
  /** End of the candidate's speech (detected) -> the backchannel clip started. */
  /** Silence the client waited before it decided the turn had ended. */
  endDetectMs?: number;
  endToBackchannelMs?: number;
  /** End of speech -> the first sound of the real reply. */
  endToReplyStartMs?: number;
  /** End of speech -> the reply finished playing. */
  endToReplyEndMs?: number;
  /** Longest silence between two sentences of the reply. */
  maxGapMs?: number;
  sentences?: number;
  /** Voice engine per sentence: clip | kokoro | browser | fallback_clip | text. */
  engines?: string[];
  /** Sentences that needed a retry or a fallback clip. */
  fallbacks?: number;
  /** Captions were shown automatically because a sentence could not be voiced. */
  autoCaption?: boolean;
}

/** Admin-only metadata on an interviewer turn: why it was asked, and how long it took. */
export interface TurnMeta {
  /** A brain decision, or a fixed move: intro | first_question | next_question | wrap_up | candidate_questions | closing | repair | moment | didnt_catch | ended. */
  decision?: BrainDecision | string;
  /** One line: why this was asked. */
  reason?: string;
  quality?: AnswerQuality;
  nervous?: boolean;
  claim?: string | null;
  /** brain = the model wrote it, fixed = fixed text, fallback = the model was unusable. */
  source?: "brain" | "fixed" | "fallback";
  /** The part the model wrote (the rest is fixed text, e.g. the next question). */
  said?: string;
  dropped?: { sentence: string; why: string }[];
  difficulty?: number;
  budget?: { used: number; budget: number; note: string };
  server?: {
    sttMs?: number;
    brainFirstTokenMs?: number | null;
    brainFirstSentenceMs?: number | null;
    brainTotalMs?: number;
    /** Request received -> first sentence ready to stream. */
    firstSentenceMs?: number | null;
    /** Request received -> reply saved. */
    totalMs?: number;
    model?: string;
    promptVersion?: string;
  };
  client?: ReplyTiming;
}

// ---------- Budgets ----------

/** Most follow-ups on one question (the third only to dig into a specific claim). */
export const MAX_FOLLOW_UPS = 3;
/** Follow-ups on a question without a claim worth digging into: a real interviewer rarely needs more. */
export const USUAL_FOLLOW_UPS = 2;
/** Follow-ups when the candidate shows nervousness on this question (spec 5.3: lower the stakes). */
export const NERVOUS_FOLLOW_UPS = 1;
/** At least this many core questions are asked before the time budget may skip a tailored one. */
export const MIN_CORE_COVERAGE = 6;
/** Planned length of the intro and the closing (for the schedule). */
const INTRO_MS = 4 * 60_000;
const CLOSING_MS = 3 * 60_000;

export interface BudgetInput {
  /** From started_at. */
  elapsedMs: number;
  /** Current core index (0-based); -1 during the intro. */
  index: number;
  total: number;
  /** When the interview starts wrapping up (40 min). */
  wrapUpAfterMs: number;
  used: number;
  /** Answer qualities on this question so far. */
  qualities: AnswerQuality[];
  /** The candidate made a specific claim on this question (a project, a number, a decision). */
  claim?: boolean;
  /** Nervousness cues were noticed on this question. */
  nervous?: boolean;
}

export interface Budget {
  budget: number;
  note: string;
  /** Time spent beyond this question's planned end (negative = ahead). */
  behindMs: number;
}

/** Planned end of core question `index` (ms from the start). */
export function plannedEnd(index: number, total: number, wrapUpAfterMs: number): number {
  const per = Math.max(60_000, (wrapUpAfterMs - INTRO_MS - CLOSING_MS) / Math.max(1, total));
  return INTRO_MS + (index + 1) * per;
}

/** How many follow-ups this question may have right now, and a short note for the brain. */
export function followUpBudget(b: BudgetInput): Budget {
  if (b.index < 0) {
    // Intro: one follow-up at most (their recent work).
    return { budget: 1, note: b.used >= 1 ? "Move on to the first technical question now." : "One follow-up on their recent work is fine.", behindMs: 0 };
  }
  const per = Math.max(60_000, (b.wrapUpAfterMs - INTRO_MS - CLOSING_MS) / Math.max(1, b.total));
  const behindMs = b.elapsedMs - plannedEnd(b.index, b.total, b.wrapUpAfterMs);
  let budget = b.claim ? MAX_FOLLOW_UPS : USUAL_FOLLOW_UPS;
  let note = b.claim ? "On schedule. A specific claim came up: digging into it is worth a follow-up." : "On schedule. Usually one follow-up is enough.";
  if (b.nervous && !b.claim) {
    budget = NERVOUS_FOLLOW_UPS;
    note = "They seem nervous here: one gentle follow-up at most, then move on.";
  }
  if (behindMs > per) {
    budget = 0;
    note = "Out of time for this question: move_on.";
  } else if (behindMs > 0) {
    budget = Math.min(budget, b.used + 1);
    note = "Running behind: at most one more follow-up, then move_on.";
  }
  // Do not over-probe good answers: after a strong answer and one follow-up, move on.
  const strong = b.qualities.filter((q) => q === "strong").length;
  if (strong >= 1 && b.used >= 1) {
    budget = Math.min(budget, b.used);
    note = "The skill is clearly shown: move_on.";
  } else if (strong >= 1) {
    budget = Math.min(budget, b.used + 1);
  }
  return { budget: Math.max(0, budget), note, behindMs };
}

/** At most one comfort line per two questions. */
export function comfortAllowed(state: BrainState, index: number): boolean {
  return state.lastComfortIndex === null || index - state.lastComfortIndex >= 2;
}

/** Nudge difficulty up after strong answers and down after struggles. Returns the new value. */
export function adaptDifficulty(current: number, quality: AnswerQuality): number {
  if (quality === "strong") return Math.min(2, current + 1);
  if (quality === "dont_know" || quality === "shallow" || quality === "blank") return Math.max(-2, current - 1);
  return current;
}

const STOP = new Set("what when where which while with your have that this from they them then than into about would could should there their does how why you the and for are was were been being explain describe tell walk through".split(" "));

/** Distinctive words of a question (length >= 4, not stop words). */
export function topicWords(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 4 && !STOP.has(w)),
  );
}

/**
 * Whether to skip the tailored question `next` (time budget): only when behind schedule, only a
 * tailored (gen-) question, only when it overlaps a question answered "strong", and never below the
 * minimum coverage of asked core questions.
 */
export function shouldSkip(o: {
  nextId: string;
  nextText: string;
  behindMs: number;
  askedCount: number;
  remainingAfter: number;
  strongTexts: string[];
}): boolean {
  if (!o.nextId.startsWith("gen-") || o.behindMs <= 0) return false;
  if (o.askedCount + o.remainingAfter < MIN_CORE_COVERAGE) return false;
  const next = topicWords(o.nextText);
  return o.strongTexts.some((t) => [...topicWords(t)].filter((w) => next.has(w)).length >= 2);
}
