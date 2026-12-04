// Listening and turn-taking for a spoken answer, like an attentive person. Pure: the caller feeds the
// mic level and the time (injected clock) and gets events back. Hints about how the last chunk ended
// ("trailing", "complete", "question") arrive from the server and change how long it waits.
//
// Events:
//  - speech_start      the candidate started talking (sustained above the speech level)
//  - cut               a ~0.7 s pause after enough speech: cut the recording here, transcribe this
//                      piece in the background (at most maxCutsPerMinute)
//  - end_candidate     the silence is long enough to take the turn: play the backchannel, upload the
//                      last piece; the turn is not over yet (grace window)
//  - resumed           the candidate spoke again during the grace window: drop the turn end, cancel
//                      the backchannel, keep listening
//  - end               the grace window passed in silence: send the answer
//  - take_your_time    no speech yet after ~9 s (once): say "Take your time." softly
//  - still_with_me     no speech yet after ~25 s (once): "Still with me?", then wait
//  - cap               180 s of answer: "Let me jump in there.", then send
//  - no_signal / signal_back   the mic delivers (almost) nothing
//
// The end-of-turn silence: base ~1.2 s; ~0.9 s after a complete sentence; up to 3.5 s after a
// trailing "and/so/because/um" or "..."; ~2.5 s after a very short answer to a big question.
import { VOICE_CONFIG } from "@/lib/voice/config";

export type TurnEvent =
  | "speech_start"
  | "cut"
  | "end_candidate"
  | "resumed"
  | "end"
  | "take_your_time"
  | "still_with_me"
  | "cap"
  | "no_signal"
  | "signal_back";

export type Tail = "complete" | "trailing" | "question" | "none";

export interface TurnOptions {
  baseEndMs: number;
  completeEndMs: number;
  trailingEndMs: number;
  shortAnswerEndMs: number;
  shortAnswerSpeechMs: number;
  hintWaitMs: number;
  chunkPauseMs: number;
  minChunkMs: number;
  maxCutsPerMinute: number;
  graceMs: number;
  takeYourTimeMs: number;
  stillWithMeMs: number;
  maxAnswerMs: number;
  speechLevel: number;
  minSpeechMs: number;
  signalLevel: number;
  noSignalMs: number;
}

const T = VOICE_CONFIG.turn;
export const DEFAULT_TURN: TurnOptions = {
  baseEndMs: T.baseEndMs,
  completeEndMs: T.completeEndMs,
  trailingEndMs: T.trailingEndMs,
  shortAnswerEndMs: T.shortAnswerEndMs,
  shortAnswerSpeechMs: T.shortAnswerSpeechMs,
  hintWaitMs: T.hintWaitMs,
  chunkPauseMs: T.chunkPauseMs,
  minChunkMs: T.minChunkMs,
  maxCutsPerMinute: T.maxCutsPerMinute,
  graceMs: T.graceMs,
  takeYourTimeMs: T.takeYourTimeMs,
  stillWithMeMs: T.stillWithMeMs,
  maxAnswerMs: VOICE_CONFIG.maxAnswerMs,
  speechLevel: VOICE_CONFIG.speechLevel,
  minSpeechMs: VOICE_CONFIG.minSpeechMs,
  signalLevel: VOICE_CONFIG.signalLevel,
  noSignalMs: VOICE_CONFIG.noSignalMs,
};

export interface ListenContext {
  /** The question is long or open (a short answer to it probably isn't finished). */
  bigQuestion?: boolean;
  /** After "give me a moment": no check-ins before this much silence. */
  patientMs?: number;
}

export interface TurnTaker {
  start(now: number, ctx?: ListenContext): void;
  /** After the interviewer said something mid-answer ("Take your time."): restart the silence clocks. */
  resume(now: number): void;
  push(level: number, now: number): TurnEvent[];
  /** The server's hint for chunk `part` (how it ended). */
  hint(part: number, tail: Tail): void;
  /** The chunk cut by the last "cut" event (or cutNow) got this part number. */
  cutPart(part: number): void;
  /** The caller cut the recording outside a "cut" event (at end_candidate or the cap). */
  cutNow(): void;
  /** Speech has been recorded since the last cut (there is something left to send). */
  readonly uncut: boolean;
  readonly hasSpeech: boolean;
  readonly ended: boolean;
  /** Speech time so far (ms, approximate: time spent above the speech level). */
  readonly speechMs: number;
  /** Loudest level since start (sent with the audio so silent clips skip transcription). */
  readonly peak: number;
  /** When the last speech was heard (the candidate's real end of speech). */
  readonly lastSpeechAt: number;
  /** Whether the candidate's last chunk looks like a question or a repeat request (no backchannel). */
  readonly lastTail: Tail;
  /** The silence the detector currently needs before it ends the turn (for tests and timing logs). */
  endThreshold(now: number): number;
}

export function createTurnTaker(options: Partial<TurnOptions> = {}): TurnTaker {
  const o = { ...DEFAULT_TURN, ...options };
  let ctx: ListenContext = {};
  let startedAt = 0;
  let idleFrom = 0;
  let speechAt: number | null = null;
  let lastSpeech = 0;
  let aboveSince: number | null = null;
  let speechMs = 0;
  let wasSpeaking = false;
  let lastPush = 0;
  let lastSignal = 0;
  let noSignal = false;
  let tookTime = false;
  let checkedIn = false;
  let ended = false;
  let peak = 0;
  // Chunks: speech since the last cut, cut times (rate limit), parts and their hints.
  let speechSinceCut = 0;
  let cutInSilence = false;
  let cutTimes: number[] = [];
  let pendingPart: number | null = null;
  const hints = new Map<number, Tail>();
  let lastTail: Tail = "none";
  // End of turn: the grace window after end_candidate.
  let graceFrom: number | null = null;

  const latestHint = (): Tail | "pending" => {
    if (!cutInSilence) return lastTail;
    if (pendingPart === null) return "pending";
    return hints.get(pendingPart) ?? "pending";
  };

  function threshold(now: number): number {
    const tail = latestHint();
    const silence = now - lastSpeech;
    const short = speechMs < o.shortAnswerSpeechMs && !!ctx.bigQuestion;
    if (tail === "pending") {
      // The last piece is being transcribed: wait for its hint, but not forever.
      return silence < o.hintWaitMs ? Number.POSITIVE_INFINITY : short ? o.shortAnswerEndMs : o.baseEndMs;
    }
    if (tail === "trailing") return o.trailingEndMs;
    if (short && tail !== "question") return tail === "complete" ? Math.max(o.completeEndMs, (o.baseEndMs + o.shortAnswerEndMs) / 2) : o.shortAnswerEndMs;
    if (tail === "complete" || tail === "question") return o.completeEndMs;
    return o.baseEndMs;
  }

  return {
    start(now, c = {}) {
      ctx = c;
      startedAt = idleFrom = lastSignal = lastPush = now;
      speechAt = null;
      lastSpeech = 0;
      aboveSince = null;
      speechMs = 0;
      wasSpeaking = false;
      noSignal = false;
      tookTime = false;
      checkedIn = false;
      ended = false;
      peak = 0;
      speechSinceCut = 0;
      cutInSilence = false;
      cutTimes = [];
      pendingPart = null;
      hints.clear();
      lastTail = "none";
      graceFrom = null;
    },
    resume(now) {
      idleFrom = lastSignal = lastPush = now;
      if (speechAt !== null) lastSpeech = now;
      aboveSince = null;
    },
    hint(part, tail) {
      hints.set(part, tail);
      if (part === pendingPart || pendingPart === null) lastTail = tail;
    },
    cutPart(part) {
      pendingPart = part;
    },
    cutNow() {
      speechSinceCut = 0;
      cutInSilence = true;
      pendingPart = null;
    },
    push(level, now) {
      if (ended || startedAt === 0) return [];
      const out: TurnEvent[] = [];
      const dt = Math.max(0, now - lastPush);
      lastPush = now;
      peak = Math.max(peak, level);

      if (level >= o.signalLevel) {
        lastSignal = now;
        if (noSignal) {
          noSignal = false;
          out.push("signal_back");
        }
      } else if (!noSignal && now - lastSignal >= o.noSignalMs) {
        noSignal = true;
        out.push("no_signal");
      }

      let speaking = false;
      if (level >= o.speechLevel) {
        aboveSince ??= now;
        if (now - aboveSince >= o.minSpeechMs) {
          speaking = true;
          // The first frame of a stretch of speech counts from when the level rose (not just this frame).
          const add = wasSpeaking ? dt : now - aboveSince;
          speechMs += add;
          speechSinceCut += add;
          if (speechAt === null) {
            speechAt = aboveSince;
            out.push("speech_start");
          }
          lastSpeech = now;
          if (cutInSilence) {
            // Speaking again after a cut: the next pause decides afresh.
            cutInSilence = false;
            pendingPart = null;
            lastTail = "none";
          }
          if (graceFrom !== null) {
            graceFrom = null;
            out.push("resumed");
          }
        }
      } else {
        aboveSince = null;
      }
      wasSpeaking = speaking;

      if (speechAt !== null) {
        if (now - speechAt >= o.maxAnswerMs) {
          ended = true;
          out.push("cap");
          return out;
        }
        if (speaking || aboveSince !== null) return out;
        const silence = now - lastSpeech;
        if (graceFrom !== null) {
          if (now - graceFrom >= o.graceMs) {
            ended = true;
            out.push("end");
          }
          return out;
        }
        // A natural pause after enough speech: cut a chunk to transcribe in the background.
        if (!cutInSilence && silence >= o.chunkPauseMs && speechSinceCut >= o.minChunkMs) {
          cutTimes = cutTimes.filter((t) => now - t < 60_000);
          if (cutTimes.length < o.maxCutsPerMinute) {
            cutTimes.push(now);
            cutInSilence = true;
            pendingPart = null;
            speechSinceCut = 0;
            out.push("cut");
          }
        }
        if (silence >= threshold(now)) {
          graceFrom = now;
          out.push("end_candidate");
        }
      } else {
        const patient = ctx.patientMs ?? 0;
        if (!tookTime && now - idleFrom >= Math.max(o.takeYourTimeMs, patient)) {
          tookTime = true;
          if (!patient) out.push("take_your_time");
        }
        if (!checkedIn && now - idleFrom >= Math.max(o.stillWithMeMs, patient)) {
          checkedIn = true;
          out.push("still_with_me");
        }
      }
      return out;
    },
    get uncut() {
      return speechSinceCut > 0;
    },
    get hasSpeech() {
      return speechAt !== null;
    },
    get ended() {
      return ended;
    },
    get speechMs() {
      return speechMs;
    },
    get peak() {
      return peak;
    },
    get lastSpeechAt() {
      return lastSpeech;
    },
    get lastTail() {
      return lastTail;
    },
    endThreshold(now) {
      return threshold(now);
    },
  };
}
