// Integrity signals: ADMIN-ONLY and ADVISORY.
//
// The interview page reports how an answer was produced (time on the question, focus changes,
// paste events, typed characters). A client can lie, so this is a hint for a human reviewer, never
// evidence. These signals:
// - are stored in their own columns (turns.signals / turns.integrity), separate from score flags;
// - are never returned to the candidate (candidate responses are parsed through strict schemas);
// - can never change a score. Structurally: scoring only receives a Question and TranscriptTurn[]
//   ({ role, text, at }), the repo's TurnRecord has no signal fields, and nothing under
//   src/ai-screening or the scoring code imports this file (a test checks the imports).
// Voice answers (phase 8): the microphone is used only to record an answer, which is transcribed and
// discarded. For voice answers the paste and instant_long_answer rules do not apply (nothing is typed
// or pasted); focus_lost and long_gap still do. The input mode is decided by the server (which route
// received the answer), never taken from the client.
import { z } from "zod";

/** Six hours: the upper bound for any duration the client may report. */
const MAX_MS = 6 * 60 * 60 * 1000;
const ms = z.number().int().min(0).max(MAX_MS);
const count = z.number().int().min(0).max(10_000);
const chars = z.number().int().min(0).max(1_000_000);

export const MAX_FOCUS_EVENTS = 50;

export const FocusEventSchema = z.strictObject({
  /** "hidden" = visibilitychange to hidden (tab switch, minimize); "blur" = window lost focus. */
  kind: z.enum(["hidden", "blur"]),
  /** Milliseconds after the question was shown. */
  at: ms,
  /** How long focus stayed away, in milliseconds (0 if it had not come back by submit). */
  ms,
});
export type FocusEvent = z.infer<typeof FocusEventSchema>;

/** Raw, client-reported data for one answer. Validated with size limits; stored as-is in turns.signals. */
export const RawSignalsSchema = z.strictObject({
  /** Question shown -> answer submitted, in ms. */
  answerMs: ms,
  focusLostCount: count,
  focusLostMs: ms,
  focusEvents: z.array(FocusEventSchema).max(MAX_FOCUS_EVENTS),
  pasteCount: count,
  pastedChars: chars,
  typedChars: chars,
  /** Set by the server from the route that received the answer. Absent on answers from before phase 8 (typed). */
  inputMode: z.enum(["text", "voice"]).optional(),
});
export type InputMode = "text" | "voice";
export type RawSignals = z.infer<typeof RawSignalsSchema>;

export const INTEGRITY_SIGNAL_TYPES = ["focus_lost", "paste", "instant_long_answer", "long_gap"] as const;
export type IntegritySignalType = (typeof INTEGRITY_SIGNAL_TYPES)[number];
export type Severity = "low" | "medium" | "high";

/** A derived, advisory signal. Deliberately has no score-like fields. */
export interface IntegritySignal {
  type: IntegritySignalType;
  severity: Severity;
  /** Neutral wording for a reviewer. Never an accusation. */
  description: string;
}

/** Thresholds, exported for tests and for the admin page legend. */
export const THRESHOLDS = {
  /** focus_lost: medium from this many events or this much time away, high from the next pair. */
  focusMediumCount: 3,
  focusMediumMs: 30_000,
  focusHighCount: 6,
  focusHighMs: 120_000,
  /** paste: medium from this many pasted characters, high when pasted text is most of a long answer. */
  pasteMediumChars: 40,
  pasteHighChars: 200,
  pasteHighShare: 0.5,
  /** instant_long_answer: non-pasted text at least this long, produced faster than these chars per minute. */
  instantMinChars: 150,
  instantMediumCpm: 450,
  instantHighCpm: 900,
  /** long_gap: time from question shown to answer (server-measured when available). */
  longGapLowMs: 5 * 60_000,
  longGapMediumMs: 8 * 60_000,
  longGapHighMs: 12 * 60_000,
} as const;

export interface DeriveInput {
  /** Client data; null when the client sent none. */
  signals: RawSignals | null;
  /** Length of the submitted answer in characters (server-side truth). */
  answerChars: number;
  /** Time between the interviewer's prompt and the answer arriving, measured by the server. */
  serverAnswerMs: number | null;
  /** How the answer arrived (server-decided). Default "text". */
  inputMode?: InputMode;
}

const minutes = (n: number) => Math.round(n / 60_000);
const seconds = (n: number) => Math.round(n / 1000);

/**
 * Derive advisory integrity signals for one answer. Pure. The output is only ever shown to admins.
 * Client durations are capped by the server-measured time, since a client can lie.
 */
export function deriveIntegrity(input: DeriveInput): IntegritySignal[] {
  const out: IntegritySignal[] = [];
  const s = input.signals;
  const server = input.serverAnswerMs ?? null;
  const voice = input.inputMode === "voice";

  if (s && (s.focusLostCount > 0 || s.focusLostMs > 0)) {
    const away = server === null ? s.focusLostMs : Math.min(s.focusLostMs, server);
    const severity: Severity =
      s.focusLostCount >= THRESHOLDS.focusHighCount || away >= THRESHOLDS.focusHighMs
        ? "high"
        : s.focusLostCount >= THRESHOLDS.focusMediumCount || away >= THRESHOLDS.focusMediumMs
          ? "medium"
          : "low";
    out.push({
      type: "focus_lost",
      severity,
      description: `The page lost focus ${s.focusLostCount} time${s.focusLostCount === 1 ? "" : "s"} (about ${seconds(away)} s in total) while this question was open. Client-reported.`,
    });
  }

  if (s && !voice && s.pasteCount > 0) {
    // Pasted text can be edited away afterwards, so count at most the answer's length.
    const pasted = input.answerChars > 0 ? Math.min(s.pastedChars, input.answerChars) : s.pastedChars;
    const share = input.answerChars > 0 ? pasted / input.answerChars : 0;
    const severity: Severity =
      pasted >= THRESHOLDS.pasteHighChars && share >= THRESHOLDS.pasteHighShare
        ? "high"
        : pasted >= THRESHOLDS.pasteMediumChars
          ? "medium"
          : "low";
    out.push({
      type: "paste",
      severity,
      description: `Text was pasted ${s.pasteCount} time${s.pasteCount === 1 ? "" : "s"} (about ${pasted} characters${input.answerChars > 0 ? `, ${Math.round(share * 100)}% of the answer` : ""}). Client-reported.`,
    });
  }

  if (s && !voice) {
    // Text that was not pasted had to be typed (or arrived some other way, e.g. autofill or drag and drop).
    const nonPasted = Math.max(0, input.answerChars - s.pastedChars);
    const elapsed = server === null ? s.answerMs : Math.min(s.answerMs, server);
    if (nonPasted >= THRESHOLDS.instantMinChars) {
      const cpm = elapsed > 0 ? nonPasted / (elapsed / 60_000) : Number.POSITIVE_INFINITY;
      if (cpm >= THRESHOLDS.instantMediumCpm) {
        out.push({
          type: "instant_long_answer",
          severity: cpm >= THRESHOLDS.instantHighCpm ? "high" : "medium",
          description: `About ${nonPasted} non-pasted characters arrived ${seconds(elapsed)} s after the question was shown (${s.typedChars} typed characters recorded). This is faster than typical typing. Client-reported.`,
        });
      }
    }
  }

  const gap = server ?? s?.answerMs ?? null;
  if (gap !== null && gap >= THRESHOLDS.longGapLowMs) {
    out.push({
      type: "long_gap",
      severity: gap >= THRESHOLDS.longGapHighMs ? "high" : gap >= THRESHOLDS.longGapMediumMs ? "medium" : "low",
      description: `About ${minutes(gap)} minutes passed between the question and this answer${server === null ? " (client-reported)" : ""}.`,
    });
  }

  return out;
}
