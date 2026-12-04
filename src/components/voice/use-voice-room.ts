"use client";
// Voice mode for the interview room, like a video call with an attentive person:
//
//  - The interviewer's reply arrives sentence by sentence (streamed) and is spoken as it arrives, in
//    ONE voice for the whole interview (see logic/voice-session).
//  - Then the mic listens. Turn-taking is adaptive (logic/turn-taking): pauses are fine, a trailing
//    "and..." gets more time, a finished sentence a little less. There is no "I'm done" button.
//  - Long answers are cut into chunks at natural pauses and transcribed in the background while the
//    candidate is still talking; at the end only the last piece is left.
//  - When the candidate stops, a short backchannel ("Mm-hm.") plays at once; if they carry on within
//    the grace window it fades out and the interviewer keeps listening.
//  - Talking over the interviewer (barge-in) fades the voice out within ~50 ms and listens.
//  - Silence before an answer: "Take your time." once, "Still with me?" once, then quiet waiting.
//  - At the longest answer length: "Let me jump in there." and the answer is sent.
//
// The candidate never sees any text of what they said. Everything heavy (Kokoro worker, model
// download) starts only when voice mode is active on this page.
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { VOICE_CONFIG } from "@/lib/voice/config";
import { JUMP_IN_LINE, ON_SCREEN_LINE, SOUND_CHECK_LINE, STILL_WITH_ME_LINE, TAKE_YOUR_TIME_LINE, pickBackchannel } from "@/lib/voice/phrases";
import { splitSentences } from "@/lib/voice/text";
import { MOMENT_TEXT } from "@/server/interview/messages";
import { AudioEngine } from "./browser/audio-engine";
import { createClipSource, type ClipSource } from "./browser/clips";
import { createKokoroClient, type KokoroClient, type ModelStatus } from "./browser/kokoro";
import { browserSupportsVoice, MicInput } from "./browser/mic-input";
import { createSynthSource, loadBrowserVoices, type SynthSource } from "./browser/synth";
import { createBargeInDetector } from "./logic/barge-in";
import { createLevelStore, type LevelStore } from "./logic/level";
import { micReducer, micUsable, type MicEvent, type MicStatus } from "./logic/mic";
import { createSpeechQueue, type QueueReport, type QueueSources, type SpeechQueue } from "./logic/speech-queue";
import { createTurnTaker, type ListenContext, type Tail, type TurnEvent } from "./logic/turn-taking";
import { VoiceSession, type SentenceSource, type SessionEngine } from "./logic/voice-session";

export type VoiceMode = "voice" | "text";
/** What the voice loop is doing. "speaking" includes preparing audio; see `playing` for actual sound. */
export type VoiceTurn = "idle" | "speaking" | "listening" | "sending";
export type SoundTest = "idle" | "playing" | "played";

/** One piece of a spoken answer, cut at a pause. */
export interface AnswerChunk {
  part: number;
  blob: Blob;
  durationMs: number;
  peakLevel: number;
}

/** How the previous reply played (admin-only latency view; sent with the next answer). */
export interface ReplyTiming {
  endDetectMs?: number;
  endToBackchannelMs?: number;
  endToReplyStartMs?: number;
  endToReplyEndMs?: number;
  maxGapMs?: number;
  sentences?: number;
  engines?: SentenceSource[];
  fallbacks?: number;
  autoCaption?: boolean;
}

/** The end of a spoken answer: every chunk has been handed to onChunk; `parts` is how many. */
export interface AnswerEnd {
  parts: number;
  durationMs: number;
  peakLevel: number;
  /** The previous reply's timing, if any. */
  replyTiming: ReplyTiming | null;
}

/** The interviewer's reply as it streams in. */
export interface ReplySink {
  say(text: string, slow?: boolean): void;
  /** The reply is complete. Resolves when it has been spoken; then the mic listens (unless done). */
  end(turn: { message: string; done: boolean }): Promise<void>;
  /** The reply failed after speaking began. */
  fail(): void;
}

export interface VoiceRoomOptions {
  /** Per-interview key for remembering the chosen mode (null while loading). */
  interviewId: string | null;
  message: string;
  /** Changes for every new interviewer message (also when the text repeats). */
  turnKey: number;
  /** The room can take an answer now. */
  ready: boolean;
  /** Upload one chunk; resolves with the server's hint about how it ended (null if it failed). */
  onChunk: (chunk: AnswerChunk) => Promise<Tail | null>;
  /** The candidate finished answering. */
  onAnswerEnd: (end: AnswerEnd) => void;
  /** The candidate is talking (used for the server keep-alive). */
  onActivity?: () => void;
}

export interface VoiceRoom {
  /** null until checked on the client. */
  supported: boolean | null;
  mode: VoiceMode;
  /** The sound check is done for this page load (audio unlocked, mic open). */
  checked: boolean;
  mic: MicStatus;
  turn: VoiceTurn;
  /** Interviewer audio is actually playing right now. */
  playing: boolean;
  micLevel: LevelStore;
  /** Interviewer loudness while Web Audio plays; NaN otherwise. */
  outputLevel: LevelStore;
  model: ModelStatus;
  /** The one voice of this interview (chosen at Start). */
  engine: SessionEngine | null;
  /** The sentence being spoken now (for captions; one line, never the candidate's words). */
  caption: string;
  /** A sentence could not be voiced (or there is no voice): captions should show. */
  captionsForced: boolean;
  soundTest: SoundTest;
  /** Start was pressed and the sound check is running (mic prompt, test line). */
  starting: boolean;
  /** Short, content-free status for an aria-live region. */
  announcement: string;
  allowMic(): void;
  playTest(): void;
  /** The one-button sound check: ask for the mic, play one line (unless `test` is false), begin. */
  start(o?: { test?: boolean }): void;
  typeInstead(): void;
  useVoice(): void;
  /** The interview is over (left, ended, done): stop speaking and close the mic. */
  hangUp(): void;
  /** The room is sending an answer: the reply's sentences go here as they arrive. */
  reply(): ReplySink;
}

const modeKey = (id: string) => `interview-mode:${id}`;
const now = () => performance.now();
const T = VOICE_CONFIG.turn;
const round = (n: number) => Math.max(0, Math.min(10 * 60_000, Math.round(n)));

declare global {
  interface Window {
    /** Development only: per-reply timings for the latency measurement. */
    __interviewTimings?: ReplyTiming[];
  }
}

/** How to listen after a message: patient after "take your time", more time after a big question. */
export function listenContext(message: string): ListenContext {
  const trimmed = message.trim();
  return {
    bigQuestion: trimmed.split(/\s+/).length > T.bigQuestionWords,
    patientMs: trimmed === MOMENT_TEXT ? T.momentWaitMs : undefined,
  };
}

export function useVoiceRoom(o: VoiceRoomOptions): VoiceRoom {
  const [supported, setSupported] = useState<boolean | null>(null);
  // The candidate's explicit choice on this page; otherwise the one remembered for this interview.
  const [chosen, setChosen] = useState<VoiceMode | null>(null);
  const [checked, setChecked] = useState(false);
  const [mic, dispatchMic] = useReducer(micReducer, "idle" as MicStatus);
  const [turn, setTurnState] = useState<VoiceTurn>("idle");
  const [playing, setPlaying] = useState(false);
  const [model, setModel] = useState<ModelStatus>({ state: "idle", progress: 0 });
  const [sessionEngine, setSessionEngine] = useState<SessionEngine | null>(null);
  const [caption, setCaption] = useState("");
  const [captionsForced, setCaptionsForced] = useState(false);
  const [soundTest, setSoundTest] = useState<SoundTest>("idle");
  const [starting, setStarting] = useState(false);
  const [announcement, setAnnouncement] = useState("");

  const micLevel = useMemo(() => createLevelStore(0), []);
  const engineRef = useRef<AudioEngine | null>(null);
  const micRef = useRef<MicInput | null>(null);
  const kokoroRef = useRef<KokoroClient | null>(null);
  const clipsRef = useRef<ClipSource | null>(null);
  const synthRef = useRef<SynthSource | null>(null);
  const sessionRef = useRef<VoiceSession | null>(null);
  /** Kokoro was still loading when a sentence needed it: don't wait for it again until it is ready. */
  const kokoroLate = useRef(false);
  const taker = useMemo(() => createTurnTaker(), []);
  const barge = useMemo(() => createBargeInDetector(), []);
  /** The reply being spoken (aborting it fades the voice out). */
  const speech = useRef<{ ac: AbortController; queue: SpeechQueue } | null>(null);
  /** A short line while listening (backchannel, "Take your time."): aborted when the candidate talks. */
  const aside = useRef<AbortController | null>(null);
  const replySeq = useRef(0);
  const turnRef = useRef<VoiceTurn>("idle");
  const playingRef = useRef(false);
  const synthPlaying = useRef(false);
  const lastActivity = useRef(0);
  const spokenKey = useRef<number | null>(null);
  /** The message a streamed reply already spoke (the room shows it next; don't speak it twice). */
  const claimed = useRef<string | null>(null);
  /** The message an answer was sent for: the room ready again with this same key means the send failed. */
  const sentKey = useRef<number | null>(null);
  // The answer being listened to.
  const answer = useRef({
    startedAt: 0,
    parts: 0,
    cutSeq: 0,
    cuts: [] as Promise<void>[],
    /** The candidate's real end of speech and when the turn end was detected / the backchannel began. */
    speechEndAt: 0,
    detectedAt: 0,
    backchannelAt: null as number | null,
    lastBackchannel: null as string | null,
    ending: false,
  });
  const pendingTiming = useRef<ReplyTiming | null>(null);
  const opts = useRef(o);
  useEffect(() => {
    opts.current = o;
  });

  // Lazily created browser objects (never on the server, never in typing-only sessions).
  const engine = useCallback(() => (engineRef.current ??= new AudioEngine()), []);
  const outputLevel = useMemo(() => (typeof window === "undefined" ? createLevelStore(Number.NaN) : engine().output), [engine]);

  const setTurn = useCallback((t: VoiceTurn) => {
    turnRef.current = t;
    setTurnState(t);
  }, []);

  // "Playing" turns off only after a short hold, so the stage doesn't drop to idle in the breath
  // between two sentences.
  const quietTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const updatePlaying = useCallback(() => {
    const p = synthPlaying.current || !Number.isNaN(engine().output.get());
    if (p) {
      if (quietTimer.current) clearTimeout(quietTimer.current);
      quietTimer.current = null;
      if (!playingRef.current) {
        playingRef.current = true;
        setPlaying(true);
      }
    } else if (playingRef.current && !quietTimer.current) {
      quietTimer.current = setTimeout(() => {
        quietTimer.current = null;
        if (synthPlaying.current || !Number.isNaN(engine().output.get())) return;
        playingRef.current = false;
        setPlaying(false);
      }, VOICE_CONFIG.playingHoldMs);
    }
  }, [engine]);

  const onMicEvent = useCallback((e: MicEvent) => dispatchMic(e), []);
  const micInput = useCallback(() => (micRef.current ??= new MicInput(onMicEvent)), [onMicEvent]);
  const clips = useCallback(() => (clipsRef.current ??= createClipSource(engine())), [engine]);
  const synth = useCallback(
    () =>
      (synthRef.current ??= createSynthSource((p) => {
        synthPlaying.current = p;
        updatePlaying();
      })),
    [updatePlaying],
  );
  const kokoro = useCallback(() => {
    if (!kokoroRef.current) {
      kokoroRef.current = createKokoroClient(engine());
      kokoroRef.current.subscribe(() => setModel(kokoroRef.current!.status()));
    }
    return kokoroRef.current;
  }, [engine]);

  const setMode = useCallback((m: VoiceMode) => {
    setChosen(m);
    const id = opts.current.interviewId;
    if (id) sessionStorage.setItem(modeKey(id), m);
  }, []);

  // ---------- Support and the remembered mode ----------

  useEffect(() => {
    const ok = browserSupportsVoice();
    const t = setTimeout(() => setSupported(ok), 0);
    return () => clearTimeout(t);
  }, []);

  // The interview id only exists on the client (it comes from the API), so reading storage here never
  // differs between the server and the first client render.
  const remembered = o.interviewId && typeof sessionStorage !== "undefined" ? sessionStorage.getItem(modeKey(o.interviewId)) : null;
  const mode: VoiceMode = supported === false ? "text" : (chosen ?? (remembered === "text" ? "text" : "voice"));

  // Voice mode before the sound check: fetch the clip manifest and start loading the model.
  useEffect(() => {
    if (!supported || mode !== "voice" || checked) return;
    void clips().preload();
    kokoro().load();
  }, [supported, mode, checked, clips, kokoro]);

  // The engine's loudness drives "playing"; a quiet output-device swap re-attaches the mic.
  useEffect(() => {
    if (!supported) return;
    const e = engine();
    const offLevel = e.output.subscribe(updatePlaying);
    const offRecreate = e.onRecreate((ctx) => micRef.current?.reattach(ctx));
    return () => {
      offLevel();
      offRecreate();
    };
  }, [supported, engine, updatePlaying]);

  // ---------- Speaking ----------

  const sources = useCallback((): QueueSources<AudioBuffer> => {
    const k = kokoroRef.current;
    return {
      clip: async (s, signal) => ((await clips().hasClip(s)) ? clips().clip(s, signal) : null),
      kokoro: k
        ? {
            // While the model is still downloading, wait for it once per interview, not once per reply.
            whenReady: async (ms) => {
              if (k.ready()) return true;
              if (kokoroLate.current) return false;
              const ok = await k.whenReady(ms);
              if (!ok) kokoroLate.current = true;
              return ok;
            },
            synth: (s, opt, signal) => k.synth(s, opt, signal),
          }
        : null,
      fallbackClip: (signal) => clips().clip(ON_SCREEN_LINE, signal),
      browser: synth(),
    };
  }, [clips, synth]);

  const newQueue = useCallback(
    (ac: AbortController, session: VoiceSession, o: { caption?: boolean } = {}): SpeechQueue =>
      createSpeechQueue<AudioBuffer>({
        session,
        sources: sources(),
        player: { enqueue: (b, signal) => engine().enqueue(b, signal), fadeOut: (ms) => engine().fadeOut(ms) },
        signal: ac.signal,
        now,
        kokoroWaitMs: VOICE_CONFIG.kokoroWaitMs,
        sentenceGapMs: VOICE_CONFIG.sentenceGapMs,
        interruptFadeMs: VOICE_CONFIG.interruptFadeMs,
        onSentence: (text, _source, forced) => {
          // A backchannel ("Mm-hm.") is not captioned: it would replace the question on screen.
          if (o.caption !== false) setCaption(text);
          if (forced) setCaptionsForced(true);
        },
      }),
    [engine, sources],
  );

  const stopAside = useCallback(() => {
    aside.current?.abort();
    aside.current = null;
  }, []);

  const stopSpeech = useCallback(() => {
    speech.current?.ac.abort();
    speech.current = null;
    stopAside();
    engine().fadeOut();
    if (typeof window !== "undefined" && "speechSynthesis" in window) window.speechSynthesis.cancel();
  }, [engine, stopAside]);

  /** Say one short line while listening (it fades out if the candidate starts talking). */
  const sayAside = useCallback(
    (text: string, o: { caption?: boolean } = {}): Promise<QueueReport | null> => {
      const session = sessionRef.current;
      if (!session || session.engine === "text") return Promise.resolve(null);
      stopAside();
      const ac = new AbortController();
      aside.current = ac;
      const q = newQueue(ac, session, o);
      q.push({ text });
      q.end();
      return q.done.finally(() => {
        if (aside.current === ac) aside.current = null;
      });
    },
    [newQueue, stopAside],
  );

  // ---------- Listening ----------

  const startListening = useCallback(
    (ctx: ListenContext) => {
      const m = micRef.current;
      if (!m?.open) {
        setTurn("idle");
        return;
      }
      if (!m.startRecording()) {
        setTurn("idle");
        dispatchMic({ type: "ended" });
        return;
      }
      const t = now();
      taker.start(t, ctx);
      Object.assign(answer.current, { startedAt: t, parts: 0, cuts: [], speechEndAt: 0, detectedAt: 0, backchannelAt: null, ending: false });
      setTurn("listening");
      setAnnouncement("Listening.");
    },
    [setTurn, taker],
  );

  /** Cut the recording here and upload the piece (transcribed in the background). */
  const cutAndUpload = useCallback(() => {
    const a = answer.current;
    const seq = ++a.cutSeq;
    const p = (async () => {
      const rec = await micRef.current?.cut();
      if (!rec) return;
      const part = a.parts++;
      if (seq === a.cutSeq) taker.cutPart(part);
      void opts.current.onChunk({ part, blob: rec.blob, durationMs: rec.durationMs, peakLevel: Math.min(1, taker.peak) }).then((tail) => {
        if (tail) taker.hint(part, tail);
      });
    })();
    a.cuts.push(p);
  }, [taker]);

  const finishAnswer = useCallback(async () => {
    const a = answer.current;
    if (a.ending) return;
    a.ending = true;
    setTurn("sending");
    sentKey.current = opts.current.turnKey;
    setAnnouncement("Got it.");
    await Promise.all(a.cuts);
    // What is left after the last cut is the silence of the grace window.
    micRef.current?.discardRecording();
    if (a.parts === 0) {
      // Nothing usable was recorded: listen again, quietly.
      a.ending = false;
      startListening(listenContext(opts.current.message));
      return;
    }
    const replyTiming = pendingTiming.current;
    pendingTiming.current = null;
    opts.current.onAnswerEnd({ parts: a.parts, durationMs: round(now() - a.startedAt), peakLevel: Math.min(1, taker.peak), replyTiming });
  }, [setTurn, startListening, taker]);

  const handleEvents = useCallback(
    (events: TurnEvent[], t: number) => {
      const a = answer.current;
      for (const e of events) {
        if (e === "speech_start") {
          stopAside();
          if (t - lastActivity.current > VOICE_CONFIG.keepAliveMs) {
            lastActivity.current = t;
            opts.current.onActivity?.();
          }
        } else if (e === "cut") {
          cutAndUpload();
        } else if (e === "end_candidate") {
          a.speechEndAt = taker.lastSpeechAt;
          a.detectedAt = t;
          a.backchannelAt = null;
          if (taker.uncut) {
            taker.cutNow();
            cutAndUpload();
          }
          // A short "Mm-hm." covers the thinking time; not after a question or a request to repeat,
          // and not after a one-word answer.
          if (taker.speechMs >= T.backchannelMinSpeechMs && taker.lastTail !== "question") {
            const line = pickBackchannel(a.lastBackchannel, Math.random());
            a.lastBackchannel = line;
            a.backchannelAt = now();
            void sayAside(line, { caption: false });
          }
        } else if (e === "resumed") {
          // They carried on: drop the backchannel and keep listening.
          stopAside();
          a.backchannelAt = null;
        } else if (e === "end") {
          void finishAnswer();
        } else if (e === "cap") {
          a.speechEndAt = a.detectedAt = t;
          a.backchannelAt = now();
          if (taker.uncut) {
            taker.cutNow();
            cutAndUpload();
          }
          void sayAside(JUMP_IN_LINE);
          void finishAnswer();
        } else if (e === "take_your_time" || e === "still_with_me") {
          void sayAside(e === "take_your_time" ? TAKE_YOUR_TIME_LINE : STILL_WITH_ME_LINE).then(() => {
            if (turnRef.current === "listening") taker.resume(now());
          });
        } else if (e === "no_signal") {
          dispatchMic({ type: "no_signal" });
        } else if (e === "signal_back") {
          dispatchMic({ type: "signal" });
        }
      }
    },
    [cutAndUpload, finishAnswer, sayAside, stopAside, taker],
  );

  // One loop while the mic is open: meter, barge-in while speaking, turn-taking while listening.
  useEffect(() => {
    if (!micUsable(mic)) return;
    const timer = setInterval(() => {
      const m = micRef.current;
      if (!m) return;
      const level = m.level();
      micLevel.set(level);
      const t = now();
      const out = engine().output.get();
      const outLevel = Number.isNaN(out) ? (synthPlaying.current ? 0.5 : 0) : out;
      if (turnRef.current === "speaking") {
        if (barge.push(level, outLevel, t)) {
          // Talking over the interviewer: fade out and listen.
          replySeq.current += 1;
          stopSpeech();
          startListening(listenContext(opts.current.message));
        }
      } else if (turnRef.current === "listening") {
        // Echo gate: while a short line plays, only speech clearly louder than its echo counts.
        const heard = outLevel > 0 && level < Math.max(VOICE_CONFIG.bargeInLevel, outLevel * VOICE_CONFIG.echoShare) ? 0 : level;
        handleEvents(taker.push(heard, t), t);
      }
    }, 33);
    return () => clearInterval(timer);
  }, [mic, micLevel, engine, barge, taker, handleEvents, startListening, stopSpeech]);

  /** Record how the reply played, for the admin latency view (sent with the next answer). */
  const recordTiming = useCallback((report: QueueReport, a: { speechEndAt: number; detectedAt: number; backchannelAt: number | null }) => {
    const timing: ReplyTiming = {
      maxGapMs: round(report.maxGapMs),
      sentences: report.sentences,
      engines: [...new Set(report.sources)],
      fallbacks: report.fallbacks,
      autoCaption: report.autoCaption,
    };
    if (a.speechEndAt > 0 && report.firstStartAt !== null && report.firstStartAt >= a.speechEndAt) {
      timing.endDetectMs = round(a.detectedAt - a.speechEndAt);
      if (a.backchannelAt !== null) timing.endToBackchannelMs = round(a.backchannelAt - a.speechEndAt);
      if (report.firstStartAt !== null) timing.endToReplyStartMs = round(report.firstStartAt - a.speechEndAt);
      if (report.endAt !== null) timing.endToReplyEndMs = round(report.endAt - a.speechEndAt);
    }
    pendingTiming.current = timing;
    if (process.env.NODE_ENV !== "production" && typeof window !== "undefined") (window.__interviewTimings ??= []).push(timing);
  }, []);

  const reply = useCallback((): ReplySink => {
    const id = ++replySeq.current;
    const session = sessionRef.current;
    // A new reply replaces anything still speaking from an older one (the backchannel keeps playing:
    // the reply is scheduled right after it).
    speech.current?.ac.abort();
    const ac = new AbortController();
    const queue = session ? newQueue(ac, session) : null;
    speech.current = queue ? { ac, queue } : null;
    barge.reset();
    // The answer this reply answers (listening for the next one resets answer.current).
    const { speechEndAt, detectedAt, backchannelAt } = answer.current;
    const answered = { speechEndAt, detectedAt, backchannelAt };
    let started = false;
    const begin = () => {
      if (started) return;
      started = true;
      setTurn("speaking");
      setAnnouncement("The interviewer is speaking.");
    };
    return {
      say(text, slow) {
        if (id !== replySeq.current || !queue) return;
        begin();
        queue.push({ text, slow });
      },
      async end(t) {
        claimed.current = t.message;
        if (!queue) return;
        if (id === replySeq.current) {
          if (queue.length === 0) for (const s of splitSentences(t.message)) queue.push({ text: s });
          begin();
        }
        queue.end();
        const report = await queue.done;
        if (speech.current?.ac === ac) speech.current = null;
        // Also after a barge-in: how soon the reply started still counts.
        if (report.sentences > 0) recordTiming(report, answered);
        if (id !== replySeq.current || report.stopped || t.done) return;
        startListening(listenContext(t.message));
      },
      fail() {
        if (id !== replySeq.current) return;
        queue?.end();
        void (queue?.done ?? Promise.resolve()).then(() => {
          if (id === replySeq.current) setTurn("idle");
        });
      },
    };
  }, [barge, newQueue, recordTiming, setTurn, startListening]);

  // A message the room shows that no streamed reply spoke (the first question, a resumed interview,
  // switching back from typing): speak it, then listen.
  useEffect(() => {
    if (!checked || mode !== "voice" || !o.ready || !o.message) return;
    if (spokenKey.current === o.turnKey) return;
    spokenKey.current = o.turnKey;
    if (claimed.current === o.message) {
      claimed.current = null;
      return;
    }
    let fired = false;
    const t = setTimeout(() => {
      fired = true;
      void reply().end({ message: o.message, done: false });
    }, 0);
    return () => {
      clearTimeout(t);
      // Cancelled before it ran (a re-render changed a dependency): let the next run speak it.
      if (!fired && spokenKey.current === o.turnKey) spokenKey.current = null;
    };
  }, [checked, mode, o.ready, o.message, o.turnKey, reply]);

  // A send that failed (the room is ready again with the same message): wait for the candidate's choice.
  useEffect(() => {
    if (o.ready && turnRef.current === "sending" && sentKey.current === o.turnKey) {
      const t = setTimeout(() => setTurn("idle"), 0);
      return () => clearTimeout(t);
    }
  }, [o.ready, o.turnKey, setTurn]);

  // The mic went away mid-answer: keep the interview, stop listening, offer typing.
  useEffect(() => {
    if ((mic === "lost" || mic === "denied" || mic === "no_device") && turnRef.current === "listening") {
      micRef.current?.discardRecording();
      const t = setTimeout(() => setTurn("idle"), 0);
      return () => clearTimeout(t);
    }
  }, [mic, setTurn]);

  // Tear down on leave.
  useEffect(
    () => () => {
      if (quietTimer.current) clearTimeout(quietTimer.current);
      speech.current?.ac.abort();
      aside.current?.abort();
      micRef.current?.close();
      kokoroRef.current?.dispose();
      engineRef.current?.close();
    },
    [],
  );

  // ---------- Actions (called from click handlers, so audio unlocks inside the gesture) ----------

  const openMic = useCallback(async () => {
    const ctx = engine().unlock();
    if (!ctx) return false;
    return micInput().start(ctx);
  }, [engine, micInput]);

  const allowMic = useCallback(() => void openMic(), [openMic]);

  const playTest = useCallback(() => {
    engine().unlock();
    setSoundTest("playing");
    const ac = new AbortController();
    void clips()
      .clip(SOUND_CHECK_LINE, ac.signal)
      .then((b) => engine().play(b, ac.signal))
      .catch(() => {})
      .finally(() => setSoundTest("played"));
  }, [clips, engine]);

  const start = useCallback(
    (o: { test?: boolean } = {}) => {
      engine().unlock();
      stopSpeech();
      setStarting(true);
      setSoundTest((s) => (s === "playing" ? "played" : s));
      void (async () => {
        const ok = micRef.current?.open ? true : await openMic();
        if (!ok) {
          setStarting(false);
          return;
        }
        // One voice for the whole interview, chosen now and never changed.
        if (!sessionRef.current) {
          const kokoroUsable = typeof Worker !== "undefined" && kokoroRef.current?.status().state !== "failed";
          if (!kokoroUsable) await loadBrowserVoices();
          sessionRef.current = new VoiceSession({ kokoroUsable, femaleBrowserVoice: !kokoroUsable && synth().available() });
          setSessionEngine(sessionRef.current.engine);
          if (sessionRef.current.engine === "text") setCaptionsForced(true);
          if (sessionRef.current.engine !== "kokoro") {
            kokoroRef.current?.dispose();
            kokoroRef.current = null;
          }
        }
        // One line in the interview's own voice, so the candidate hears the level before it matters.
        const voiceEngine = sessionRef.current.engine;
        if (o.test !== false && voiceEngine !== "text") {
          const ac = new AbortController();
          aside.current?.abort();
          aside.current = ac;
          const cap = setTimeout(() => ac.abort(), 9000);
          setSoundTest("playing");
          try {
            if (voiceEngine === "kokoro") await engine().play(await clips().clip(SOUND_CHECK_LINE, ac.signal), ac.signal);
            else await synth().speak(SOUND_CHECK_LINE, {}, ac.signal);
          } catch {
            // No line is fine: the interview starts anyway.
          }
          clearTimeout(cap);
          if (aside.current === ac) aside.current = null;
          setSoundTest("played");
        }
        spokenKey.current = null;
        setStarting(false);
        setChecked(true);
      })();
    },
    [clips, engine, openMic, stopSpeech, synth],
  );

  const typeInstead = useCallback(() => {
    replySeq.current += 1;
    stopSpeech();
    micRef.current?.close();
    dispatchMic({ type: "reset" });
    micLevel.set(0);
    setTurn("idle");
    setMode("text");
    setAnnouncement("Typing mode. Type your answer in the box.");
  }, [micLevel, setMode, setTurn, stopSpeech]);

  const hangUp = useCallback(() => {
    replySeq.current += 1;
    stopSpeech();
    aside.current?.abort();
    micRef.current?.close();
    setTurn("idle");
  }, [setTurn, stopSpeech]);

  const useVoice = useCallback(() => {
    setMode("voice");
    if (!checked) return; // the sound check comes first
    void openMic().then((ok) => {
      if (ok) startListening(listenContext(opts.current.message));
    });
  }, [checked, openMic, setMode, startListening]);

  return {
    supported,
    mode,
    checked,
    mic,
    turn,
    playing,
    micLevel,
    outputLevel,
    model,
    engine: sessionEngine,
    caption,
    captionsForced,
    soundTest,
    starting,
    announcement,
    allowMic,
    playTest,
    start,
    typeInstead,
    useVoice,
    hangUp,
    reply,
  };
}
