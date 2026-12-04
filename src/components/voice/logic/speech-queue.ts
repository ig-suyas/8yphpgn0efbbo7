// The interviewer's speech for one reply, sentence by sentence, as the sentences arrive. Pure logic:
// the sources and the player are injected (Web Audio + worker in the browser, fakes in tests).
//
//  - Each sentence is prepared as soon as it arrives (speak-ahead): the next one is generated while
//    the current one plays, and buffers are scheduled back to back on the audio clock (gapless).
//  - The session engine decides the source (one voice for the whole interview, see voice-session):
//      kokoro:  pre-generated clip if there is one, else Kokoro; Kokoro late -> wait, retry once,
//               then the pre-generated "I'll put that one on screen for you." and a caption. That
//               line is said once per reply: later misses in the same reply go straight to captions
//               (no second wait).
//      browser: the female browser voice for every sentence.
//      text:    nothing is voiced; each sentence is shown as a caption for a reading pause.
//  - Abort fades out (50 ms) instead of cutting.
import type { SentenceSource, VoiceSession } from "./voice-session";

export interface SpeechItem {
  text: string;
  /** Say it a little slower (a rephrase). */
  slow?: boolean;
}

export interface QueueSources<B> {
  /** The pre-generated clip for this sentence, or null. Rejects only on a real failure. */
  clip(sentence: string, signal: AbortSignal): Promise<B | null>;
  kokoro: {
    /** Resolves true once the model is ready (false after `ms`). */
    whenReady(ms: number): Promise<boolean>;
    synth(sentence: string, o: { slow?: boolean }, signal: AbortSignal): Promise<B>;
  } | null;
  /** The pre-generated af_heart fallback line. */
  fallbackClip(signal: AbortSignal): Promise<B | null>;
  browser: { speak(sentence: string, o: { slow?: boolean }, signal: AbortSignal): Promise<void> } | null;
}

export interface Scheduled {
  /** perf-time when the buffer starts and ends (from the audio clock). */
  startAt: number;
  endAt: number;
  /** Resolves (with the perf-time) when it has finished playing or was stopped. */
  ended: Promise<number>;
}

export interface QueuePlayer<B> {
  /** Schedule after everything already scheduled (plus the sentence gap). */
  enqueue(buffer: B, signal: AbortSignal): Scheduled;
  /** Fade everything out over `ms` and stop. */
  fadeOut(ms: number): void;
}

export interface QueueOptions<B> {
  session: VoiceSession;
  sources: QueueSources<B>;
  player: QueuePlayer<B>;
  signal: AbortSignal;
  now: () => number;
  /** How long a Kokoro sentence may take before the retry / fallback. */
  kokoroWaitMs: number;
  sentenceGapMs: number;
  interruptFadeMs: number;
  /** Each sentence as it starts (captions show the current line only). */
  onSentence?: (text: string, source: SentenceSource, caption: boolean) => void;
  /** Reading pause per word in a text-only session. */
  readMsPerWord?: number;
}

export interface QueueReport {
  sentences: number;
  /** perf-time of the first sound (or caption), null if nothing played. */
  firstStartAt: number | null;
  endAt: number | null;
  /** Longest silence between two sentences beyond the planned breath gap. */
  maxGapMs: number;
  sources: SentenceSource[];
  /** Kokoro retries plus sentences that could not be voiced. */
  fallbacks: number;
  /** A sentence went on screen as a caption because it could not be voiced. */
  autoCaption: boolean;
  stopped: boolean;
}

type Prepared<B> = { source: SentenceSource; buffer: B | null; caption: boolean; slow?: boolean };

const timeout = <T>(p: Promise<T>, ms: number): Promise<T | "timeout"> =>
  new Promise((resolve, reject) => {
    const t = setTimeout(() => resolve("timeout"), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });

export interface SpeechQueue {
  push(item: SpeechItem): void;
  /** No more sentences will come. */
  end(): void;
  readonly done: Promise<QueueReport>;
  /** Sentences pushed so far. */
  readonly length: number;
}

export function createSpeechQueue<B>(o: QueueOptions<B>): SpeechQueue {
  const items: SpeechItem[] = [];
  const prepared: Promise<Prepared<B>>[] = [];
  let ended = false;
  let wake: (() => void) | null = null;
  const poke = () => {
    const w = wake;
    wake = null;
    w?.();
  };
  const engine = o.session.engine;
  const report: QueueReport = { sentences: 0, firstStartAt: null, endAt: null, maxGapMs: 0, sources: [], stopped: false, fallbacks: 0, autoCaption: false };
  /** Kokoro missed once in this reply: don't wait for it again, and don't repeat the fallback line. */
  let kokoroMissed = false;
  let fallbackSaid = false;
  /** Kokoro sentences are made one after another (the worker is serial anyway), so a miss is known before the next. */
  let kokoroTurn: Promise<void> = Promise.resolve();
  const retried = () => {
    report.fallbacks += 1;
    o.session.retried();
  };

  async function viaKokoro(item: SpeechItem): Promise<B | null> {
    const k = o.sources.kokoro;
    if (!k || kokoroMissed) return null;
    if (!(await k.whenReady(o.kokoroWaitMs))) return null;
    let first: Promise<B> | null = k.synth(item.text, { slow: item.slow }, o.signal);
    try {
      const r = await timeout(first, o.kokoroWaitMs);
      if (r !== "timeout") return r;
      // Late: count it, and give the same generation one more window (the worker is serial).
      retried();
      const again = await timeout(first, o.kokoroWaitMs);
      return again === "timeout" ? null : again;
    } catch {
      if (o.signal.aborted) return null;
      first = null;
      // Failed: retry once.
      retried();
      try {
        const r = await timeout(k.synth(item.text, { slow: item.slow }, o.signal), o.kokoroWaitMs);
        return r === "timeout" ? null : r;
      } catch {
        return null;
      }
    }
  }

  async function prepare(item: SpeechItem): Promise<Prepared<B>> {
    if (engine === "text") return { source: "text", buffer: null, caption: true };
    if (engine === "browser") return { source: "browser", buffer: null, caption: false, slow: item.slow };
    // kokoro session: a clip is the same voice, made ahead of time (never for a slowed rephrase).
    if (!item.slow) {
      try {
        const c = await o.sources.clip(item.text, o.signal);
        if (c) return { source: "clip", buffer: c, caption: false };
      } catch {
        /* fall through to Kokoro */
      }
    }
    const prev = kokoroTurn;
    let release = () => {};
    kokoroTurn = new Promise<void>((r) => (release = r));
    await prev;
    try {
      const k = await viaKokoro(item);
      if (k) return { source: "kokoro", buffer: k, caption: false };
      kokoroMissed = true;
      // The fallback line once per reply; after that the sentence only goes on screen.
      const f = fallbackSaid ? null : await o.sources.fallbackClip(o.signal).catch(() => null);
      if (f) fallbackSaid = true;
      return { source: "fallback_clip", buffer: f, caption: true };
    } finally {
      release();
    }
  }

  const done = (async (): Promise<QueueReport> => {
    let prevEnd: number | null = null;
    let lastEnded: Promise<number> | null = null;
    /** The last scheduled caption has been shown (keeps captions in order whatever the timers do). */
    let lastShown: Promise<void> = Promise.resolve();
    const onAbort = () => o.player.fadeOut(o.interruptFadeMs);
    o.signal.addEventListener("abort", onAbort, { once: true });
    try {
      for (let i = 0; ; i++) {
        while (i >= items.length && !ended && !o.signal.aborted) await new Promise<void>((r) => (wake = r));
        if (o.signal.aborted || i >= items.length) break;
        const p = await prepared[i];
        if (o.signal.aborted) break;
        o.session.record(p.source);
        report.sources.push(p.source);
        report.sentences += 1;
        if (p.source === "fallback_clip") {
          report.fallbacks += 1;
          report.autoCaption = true;
        }
        const text = items[i].text;
        if (p.source === "browser") {
          if (lastEnded) await lastEnded;
          await lastShown;
          const start = o.now();
          report.firstStartAt ??= start;
          if (prevEnd !== null) report.maxGapMs = Math.max(report.maxGapMs, start - prevEnd);
          o.onSentence?.(text, p.source, false);
          await o.sources.browser?.speak(text, { slow: p.slow }, o.signal).catch(() => {});
          prevEnd = o.now();
          continue;
        }
        if (p.source === "text" || !p.buffer) {
          // Caption only (text session, or no fallback clip available): a reading pause.
          if (lastEnded) await lastEnded;
          await lastShown;
          const start = o.now();
          report.firstStartAt ??= start;
          o.onSentence?.(text, p.source, true);
          const words = text.split(/\s+/).length;
          await new Promise((r) => setTimeout(r, Math.min(8000, words * (o.readMsPerWord ?? 280))));
          prevEnd = o.now();
          continue;
        }
        // Audio: schedule gapless after what is already scheduled. A sentence ready in time starts
        // exactly one breath after the previous one; a late one shows up as a gap.
        const s = o.player.enqueue(p.buffer, o.signal);
        report.firstStartAt ??= s.startAt;
        if (prevEnd !== null) report.maxGapMs = Math.max(report.maxGapMs, s.startAt - prevEnd - o.sentenceGapMs);
        prevEnd = s.endAt;
        lastEnded = s.ended;
        // Captions follow the sentence that is actually playing (the fallback line plays while the
        // sentence itself goes on screen).
        const caption = p.caption;
        lastShown = new Promise<void>((shown) =>
          setTimeout(() => {
            if (!o.signal.aborted) o.onSentence?.(text, p.source, caption);
            shown();
          }, Math.max(0, s.startAt - o.now())),
        );
      }
      if (lastEnded && !o.signal.aborted) await lastEnded;
    } finally {
      o.signal.removeEventListener("abort", onAbort);
    }
    report.stopped = o.signal.aborted;
    report.endAt = o.now();
    return report;
  })();

  return {
    push(item) {
      if (ended || !item.text.trim()) return;
      items.push(item);
      prepared.push(prepare(item));
      poke();
    },
    end() {
      ended = true;
      poke();
    },
    done,
    get length() {
      return items.length;
    },
  };
}
