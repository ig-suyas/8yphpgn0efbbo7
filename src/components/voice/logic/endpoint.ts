// End-of-speech detector for a spoken answer. Pure: the caller feeds the mic level and the current
// time (an injected clock), and gets events back.
//
// - "speech_start": the level stayed above the speech level for minSpeechMs (clicks don't count).
// - "end": after speech, the level stayed below the speech level for endSilenceMs (3 s by default).
//   Shorter pauses never end the turn: pauses are never penalized.
// - "cap": the answer reached maxAnswerMs (180 s) from the first speech; it is submitted as normal.
// - "no_signal" / "signal_back": the mic delivered (almost) nothing for noSignalMs ("we can't hear you").
// - "still_there": no speech for stillThereMs after the mic opened (once per question).
// - "restart": no speech for idleRestartMs; the caller restarts the recorder to keep uploads small.
import { VOICE_CONFIG } from "@/lib/voice/config";

export type EndpointEvent = "speech_start" | "end" | "cap" | "no_signal" | "signal_back" | "still_there" | "restart";

export interface EndpointOptions {
  endSilenceMs: number;
  maxAnswerMs: number;
  speechLevel: number;
  minSpeechMs: number;
  signalLevel: number;
  noSignalMs: number;
  stillThereMs: number;
  idleRestartMs: number;
}

export const DEFAULT_ENDPOINT: EndpointOptions = {
  endSilenceMs: VOICE_CONFIG.endSilenceMs,
  maxAnswerMs: VOICE_CONFIG.maxAnswerMs,
  speechLevel: VOICE_CONFIG.speechLevel,
  minSpeechMs: VOICE_CONFIG.minSpeechMs,
  signalLevel: VOICE_CONFIG.signalLevel,
  noSignalMs: VOICE_CONFIG.noSignalMs,
  stillThereMs: VOICE_CONFIG.stillThereMs,
  idleRestartMs: VOICE_CONFIG.idleRestartMs,
};

export interface EndpointDetector {
  /** Start (or restart) listening for a new answer. */
  start(now: number): void;
  /** After the interviewer spoke a prompt mid-answer ("Are you still there?"): restart the silence clocks. */
  resume(now: number): void;
  push(level: number, now: number): EndpointEvent[];
  readonly hasSpeech: boolean;
  readonly ended: boolean;
  /** Loudest level since start (sent with the clip so silent clips skip transcription). */
  readonly peak: number;
}

export function createEndpointDetector(options: Partial<EndpointOptions> = {}): EndpointDetector {
  const o = { ...DEFAULT_ENDPOINT, ...options };
  let startedAt = 0;
  let idleFrom = 0;
  let restartFrom = 0;
  let speechAt: number | null = null;
  let lastSpeech = 0;
  let aboveSince: number | null = null;
  let lastSignal = 0;
  let noSignal = false;
  let stillThere = false;
  let ended = false;
  let peak = 0;

  return {
    start(now) {
      startedAt = idleFrom = restartFrom = lastSignal = now;
      speechAt = null;
      lastSpeech = 0;
      aboveSince = null;
      noSignal = false;
      stillThere = false;
      ended = false;
      peak = 0;
    },
    resume(now) {
      idleFrom = restartFrom = lastSignal = now;
      if (speechAt !== null) lastSpeech = now;
      aboveSince = null;
    },
    push(level, now) {
      if (ended || startedAt === 0) return [];
      const out: EndpointEvent[] = [];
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

      if (level >= o.speechLevel) {
        aboveSince ??= now;
        if (now - aboveSince >= o.minSpeechMs) {
          if (speechAt === null) {
            speechAt = aboveSince;
            out.push("speech_start");
          }
          lastSpeech = now;
        }
      } else {
        aboveSince = null;
      }

      if (speechAt !== null) {
        if (now - speechAt >= o.maxAnswerMs) {
          ended = true;
          out.push("cap");
        } else if (aboveSince === null && now - lastSpeech >= o.endSilenceMs) {
          // Never while the voice is up again (still inside the minSpeechMs debounce).
          ended = true;
          out.push("end");
        }
      } else {
        if (!stillThere && now - idleFrom >= o.stillThereMs) {
          stillThere = true;
          out.push("still_there");
        }
        if (now - restartFrom >= o.idleRestartMs) {
          restartFrom = now;
          out.push("restart");
        }
      }
      return out;
    },
    get hasSpeech() {
      return speechAt !== null;
    },
    get ended() {
      return ended;
    },
    get peak() {
      return peak;
    },
  };
}
