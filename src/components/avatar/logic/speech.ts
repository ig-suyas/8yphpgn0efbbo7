// Lip sync and speech-timed gestures.
// Priority: when `audioLevel` is given (phase 8, real audio) it drives the mouth; otherwise the mouth
// follows a syllable-timed envelope built from `speechText`. Empty text or silence keeps it closed.
import type { Gesture, InterviewerState } from "./types";

export interface Syllable {
  /** ms from the start of speech */
  start: number;
  dur: number;
  /** 0..1 how wide this syllable opens the mouth */
  peak: number;
  /** index of the word it belongs to */
  word: number;
}
export interface Phrase {
  start: number;
  end: number;
}
export interface SpeechTimeline {
  syllables: Syllable[];
  /** Word spans (ms), used to keep the mouth a little open between syllables of one word. */
  words: Phrase[];
  /** Sentence / clause spans (ms), used to time gestures. */
  phrases: Phrase[];
  /** Total length in ms. */
  total: number;
}

export const EMPTY_TIMELINE: SpeechTimeline = { syllables: [], words: [], phrases: [], total: 0 };

/** Rough English syllable count: vowel groups, minus a silent final "e", at least 1. Digits count one each. */
export function countSyllables(word: string): number {
  const w = word.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!w) return 0;
  const digits = (w.match(/[0-9]/g) ?? []).length;
  const letters = w.replace(/[0-9]/g, "");
  if (!letters) return digits;
  let groups = (letters.match(/[aeiouy]+/g) ?? []).length;
  if (letters.length > 2 && /[^aeiouy]e$/.test(letters) && !/[^aeiouy]le$/.test(letters)) groups -= 1;
  return Math.max(1, groups) + digits;
}

export interface TimelineOptions {
  syllableMs?: number;
  wordGapMs?: number;
  commaMs?: number;
  stopMs?: number;
}

/** Build a syllable timeline from text (deterministic: the same text always gives the same mouth). */
export function buildSpeechTimeline(text: string, { syllableMs = 175, wordGapMs = 45, commaMs = 230, stopMs = 420 }: TimelineOptions = {}): SpeechTimeline {
  const tokens = (text ?? "").trim().split(/\s+/).filter(Boolean);
  const syllables: Syllable[] = [];
  const words: Phrase[] = [];
  const phrases: Phrase[] = [];
  let t = 0;
  let phraseStart: number | null = null;
  tokens.forEach((token, wi) => {
    const n = countSyllables(token);
    if (n > 0) {
      if (phraseStart === null) phraseStart = t;
      const wordStart = t;
      for (let i = 0; i < n; i++) {
        // Deterministic variety: stressed first syllable on longer words, softer endings.
        const seed = Math.sin((wi + 1) * 12.9898 + i * 78.233) * 43758.5453;
        const jitter = seed - Math.floor(seed);
        const peak = Math.min(1, 0.55 + 0.35 * jitter + (i === 0 && n > 1 ? 0.12 : 0));
        const dur = syllableMs * (0.85 + 0.3 * jitter);
        syllables.push({ start: t, dur, peak, word: words.length });
        t += dur;
      }
      words.push({ start: wordStart, end: t });
    }
    const pause = /[.!?]["')\]]*$/.test(token) ? stopMs : /[,;:—–-]["')\]]*$/.test(token) ? commaMs : wordGapMs;
    if (pause >= commaMs && phraseStart !== null) {
      phrases.push({ start: phraseStart, end: t });
      phraseStart = null;
    }
    t += wi < tokens.length - 1 ? pause : 0;
  });
  if (phraseStart !== null) phrases.push({ start: phraseStart, end: t });
  const total = syllables.length ? syllables[syllables.length - 1].start + syllables[syllables.length - 1].dur : 0;
  return { syllables, words, phrases, total };
}

/** Mouth openness 0..1 at `ms` into the timeline. 0 before, between words, and after the end. */
export function envelopeAt(tl: SpeechTimeline, ms: number): number {
  if (ms < 0 || ms >= tl.total || tl.syllables.length === 0) return 0;
  // Binary search the syllable that contains ms.
  let lo = 0;
  let hi = tl.syllables.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (tl.syllables[mid].start <= ms) lo = mid;
    else hi = mid - 1;
  }
  const s = tl.syllables[lo];
  const u = (ms - s.start) / s.dur;
  if (u < 0 || u >= 1) return 0; // in a pause between words
  const bump = Math.sin(Math.PI * u) ** 0.8 * s.peak;
  // Inside a word the mouth does not fully shut between syllables.
  const word = tl.words[s.word];
  const inside = word && ms > word.start + 30 && ms < word.end - 30 ? 0.14 : 0;
  return Math.max(bump, inside);
}

/** Map a voice loudness (0..1) to mouth openness, with a small noise gate so silence closes it. */
export function audioToMouth(level: number): number {
  if (!Number.isFinite(level)) return 0;
  const l = Math.min(1, Math.max(0, level));
  if (l < 0.04) return 0;
  return Math.min(1, ((l - 0.04) / 0.6) ** 0.7);
}

export interface MouthInput {
  state: InterviewerState;
  audioLevel?: number;
  timeline: SpeechTimeline;
  /** ms since the interviewer started speaking this message */
  elapsedMs: number;
  reducedMotion?: boolean;
}

export type MouthSource = "audio" | "text" | "none";

/** Which input drives the mouth: audioLevel always wins over speechText. */
export function mouthSource({ state, audioLevel, timeline, reducedMotion }: Omit<MouthInput, "elapsedMs">): MouthSource {
  if (state !== "speaking" || reducedMotion) return "none";
  if (audioLevel !== undefined) return "audio";
  return timeline.syllables.length ? "text" : "none";
}

export function mouthTarget(input: MouthInput): number {
  switch (mouthSource(input)) {
    case "audio":
      return audioToMouth(input.audioLevel as number);
    case "text":
      return envelopeAt(input.timeline, input.elapsedMs);
    default:
      return 0;
  }
}

const PHRASE_GESTURES: readonly Gesture[] = ["open_palm", "emphasis", "rest"];
const AUDIO_GESTURES: readonly Gesture[] = ["open_palm", "rest", "emphasis", "rest"];

/**
 * Hand gesture timed loosely to speech. With text: one gesture per sentence or clause (open palm
 * first), held inside the phrase and back to rest at its edges; short phrases stay at rest.
 * With audio only: a slow cycle while speaking. Never anything outside the speaking state.
 */
export function gestureAt(input: MouthInput): Gesture {
  const source = mouthSource(input);
  if (source === "none") return "rest";
  if (source === "audio") {
    const k = Math.floor(Math.max(0, input.elapsedMs) / 3200);
    return AUDIO_GESTURES[k % AUDIO_GESTURES.length];
  }
  const ms = input.elapsedMs;
  const phrases = input.timeline.phrases;
  for (let i = 0; i < phrases.length; i++) {
    const p = phrases[i];
    if (ms < p.start || ms > p.end) continue;
    if (p.end - p.start < 1100) return "rest";
    if (ms < p.start + 200 || ms > p.end - 250) return "rest";
    return PHRASE_GESTURES[i % PHRASE_GESTURES.length];
  }
  return "rest";
}
