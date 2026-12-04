// One voice for the whole interview. Pure.
//
// The engine is chosen once, when the call starts, and never changes:
//  - "kokoro":  pre-generated clips + Kokoro in the browser. Both are the af_heart voice, so they are
//               the same voice (clips are simply made ahead of time).
//  - "browser": only when Kokoro can never load on this device: the browser's own speech, and only a
//               female English voice (closest to af_heart). Every line uses it, clips included.
//  - "text":    neither is possible: the interviewer's lines are shown as captions, nothing is voiced.
//
// Inside a "kokoro" session a sentence Kokoro cannot make in time is waited for, retried once, and
// then replaced by a pre-generated af_heart line ("I'll put that one on screen for you.") with the
// sentence shown as a caption. The browser voice is never mixed in. Every fallback is logged per turn.

export type SessionEngine = "kokoro" | "browser" | "text";
/** What actually produced one sentence. Allowed per engine: see ALLOWED_SOURCES. */
export type SentenceSource = "clip" | "kokoro" | "fallback_clip" | "browser" | "text";

export const ALLOWED_SOURCES: Record<SessionEngine, SentenceSource[]> = {
  kokoro: ["clip", "kokoro", "fallback_clip"],
  browser: ["browser"],
  text: ["text"],
};

export interface EngineInput {
  /** Kokoro is loaded or still loading (not failed). */
  kokoroUsable: boolean;
  /** A female English browser voice exists. */
  femaleBrowserVoice: boolean;
}

export function chooseEngine(i: EngineInput): SessionEngine {
  if (i.kokoroUsable) return "kokoro";
  if (i.femaleBrowserVoice) return "browser";
  return "text";
}

export interface TurnVoiceLog {
  sources: SentenceSource[];
  fallbacks: number;
  /** Captions were turned on automatically for a sentence that could not be voiced. */
  autoCaption: boolean;
}

export class VoiceSession {
  readonly engine: SessionEngine;
  private log: TurnVoiceLog = { sources: [], fallbacks: 0, autoCaption: false };
  /** Every source used this session, in order (tests check it never mixes engines). */
  readonly history: SentenceSource[] = [];

  constructor(input: EngineInput) {
    this.engine = chooseEngine(input);
  }

  /** Record what produced a sentence. Throws if it would mix voices (a bug, never a runtime path). */
  record(source: SentenceSource): void {
    if (!ALLOWED_SOURCES[this.engine].includes(source)) {
      throw new Error(`voice mix: ${source} in a ${this.engine} session`);
    }
    this.history.push(source);
    this.log.sources.push(source);
    if (source === "fallback_clip") {
      this.log.fallbacks += 1;
      this.log.autoCaption = true;
    }
  }

  /** A retry happened (counted, even when the retry then worked). */
  retried(): void {
    this.log.fallbacks += 1;
  }

  /** The log of the turn so far, and start a new one. */
  takeTurnLog(): TurnVoiceLog {
    const l = this.log;
    this.log = { sources: [], fallbacks: 0, autoCaption: false };
    return l;
  }
}

/** Browser voices that are female and English, by name (the API has no gender field). */
const FEMALE_NAMES =
  /\b(female|woman|zira|aria|jenny|samantha|karen|moira|tessa|victoria|fiona|serena|susan|hazel|libby|sonia|emma|ava|allison|joanna|kendra|kimberly|salli|ivy|amy|olivia|natasha|clara|michelle|catherine|heera|veena|kathy|shelley|sandy|flo|grandma)\b/i;
const MALE_NAMES = /\b(male|man|david|mark|guy|daniel|alex|fred|tom|james|ryan|george|eric|ralph|bruce|aaron|arthur|rishi|reed|rocko|grandpa|junior|albert)\b/i;

export interface VoiceLike {
  name: string;
  lang: string;
  default?: boolean;
  localService?: boolean;
}

/** The female English browser voice to use, or null (then the browser voice is never used). */
export function pickFemaleVoice<V extends VoiceLike>(voices: V[]): V | null {
  const en = voices.filter((v) => /^en(-|_|$)/i.test(v.lang));
  const female = en.filter((v) => (FEMALE_NAMES.test(v.name) || /google uk english female/i.test(v.name)) && !(MALE_NAMES.test(v.name) && !/female/i.test(v.name)));
  const rank = (v: V) => (/en-US/i.test(v.lang) ? 0 : /en-GB/i.test(v.lang) ? 1 : 2) + (v.localService ? 0 : 0.5);
  return female.sort((a, b) => rank(a) - rank(b))[0] ?? null;
}
