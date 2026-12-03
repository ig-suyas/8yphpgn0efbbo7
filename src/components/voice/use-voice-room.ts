"use client";
// Voice mode for the interview room: the interviewer speaks each message, then the mic opens, the
// answer ends after a long silence (or "I'm done", or the maximum length) and the audio goes to the
// server, which turns it into text. The candidate never sees any text of what they said.
//
// Everything heavy (Kokoro worker, model download) starts only when voice mode is active on this page.
// Typing stays available at all times; any mic problem falls back to it calmly.
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { VOICE_CONFIG } from "@/lib/voice/config";
import { SOUND_CHECK_LINE, STILL_THERE_LINE } from "@/lib/voice/phrases";
import { AudioEngine } from "./browser/audio-engine";
import { createClipSource, type ClipSource } from "./browser/clips";
import { createKokoroClient, type KokoroClient, type ModelStatus } from "./browser/kokoro";
import { browserSupportsVoice, MicInput } from "./browser/mic-input";
import { createSynthSource, type SynthSource } from "./browser/synth";
import { createBargeInDetector } from "./logic/barge-in";
import { createEndpointDetector, type EndpointEvent } from "./logic/endpoint";
import { createLevelStore, type LevelStore } from "./logic/level";
import { micReducer, micUsable, type MicEvent, type MicStatus } from "./logic/mic";
import { speakMessage, type SpeechSources } from "./logic/speaker";

export type VoiceMode = "voice" | "text";
/** What the voice loop is doing. "speaking" includes preparing audio; see `playing` for actual sound. */
export type VoiceTurn = "idle" | "speaking" | "listening" | "sending";
export type SoundTest = "idle" | "playing" | "played";

export interface AudioAnswer {
  blob: Blob;
  durationMs: number;
  peakLevel: number;
}

export interface VoiceRoomOptions {
  /** Per-interview key for remembering the chosen mode (null while loading). */
  interviewId: string | null;
  message: string;
  /** Changes for every new interviewer message (also when the text repeats). */
  turnKey: number;
  /** The room can take an answer now. */
  ready: boolean;
  onAnswer: (answer: AudioAnswer) => void;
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
  basic: boolean;
  soundTest: SoundTest;
  /** Short, content-free status for an aria-live region. */
  announcement: string;
  allowMic(): void;
  playTest(): void;
  start(basic?: boolean): void;
  done(): void;
  typeInstead(): void;
  useVoice(): void;
}

const modeKey = (id: string) => `interview-mode:${id}`;
const now = () => performance.now();

export function useVoiceRoom(o: VoiceRoomOptions): VoiceRoom {
  const [supported, setSupported] = useState<boolean | null>(null);
  // The candidate's explicit choice on this page; otherwise the one remembered for this interview.
  const [chosen, setChosen] = useState<VoiceMode | null>(null);
  const [checked, setChecked] = useState(false);
  const [mic, dispatchMic] = useReducer(micReducer, "idle" as MicStatus);
  const [turn, setTurnState] = useState<VoiceTurn>("idle");
  const [playing, setPlaying] = useState(false);
  const [model, setModel] = useState<ModelStatus>({ state: "idle", progress: 0 });
  const [basic, setBasic] = useState(false);
  const [soundTest, setSoundTest] = useState<SoundTest>("idle");
  const [announcement, setAnnouncement] = useState("");

  const micLevel = useMemo(() => createLevelStore(0), []);
  const engineRef = useRef<AudioEngine | null>(null);
  const micRef = useRef<MicInput | null>(null);
  const kokoroRef = useRef<KokoroClient | null>(null);
  const clipsRef = useRef<ClipSource | null>(null);
  const synthRef = useRef<SynthSource | null>(null);
  const detector = useMemo(() => createEndpointDetector(), []);
  const barge = useMemo(() => createBargeInDetector(), []);
  const speechAbort = useRef<AbortController | null>(null);
  const turnRef = useRef<VoiceTurn>("idle");
  const playingRef = useRef(false);
  const synthPlaying = useRef(false);
  const lastActivity = useRef(0);
  const spokenKey = useRef<number | null>(null);
  /** The message an answer was sent for: the room ready again with this same key means the send failed. */
  const sentKey = useRef<number | null>(null);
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

  // "Playing" turns off only after a short hold, so the stage doesn't drop to idle in the gap between
  // two sentences (each sentence is its own buffer or utterance).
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
    if (!supported || mode !== "voice" || checked || basic) return;
    void clips().preload();
    kokoro().load();
  }, [supported, mode, checked, basic, clips, kokoro]);

  // ---------- Speaking ----------

  const sources = useCallback(
    (): SpeechSources<AudioBuffer> => ({
      hasClip: (s) => clips().hasClip(s),
      clip: (s, signal) => clips().clip(s, signal),
      kokoro: kokoroRef.current,
      synth: synth(),
    }),
    [clips, synth],
  );

  const stopSpeech = useCallback(() => {
    speechAbort.current?.abort();
    speechAbort.current = null;
    engine().stop();
    if (typeof window !== "undefined" && "speechSynthesis" in window) window.speechSynthesis.cancel();
  }, [engine]);

  const say = useCallback(
    async (text: string): Promise<boolean> => {
      stopSpeech();
      const ac = new AbortController();
      speechAbort.current = ac;
      barge.reset();
      const unsub = engine().output.subscribe(updatePlaying);
      try {
        await speakMessage(text, {
          sources: sources(),
          player: { play: (b, signal) => engine().play(b, signal) },
          signal: ac.signal,
          basicOnly: basic,
          kokoroFirstMs: VOICE_CONFIG.kokoroFirstMs,
        });
      } finally {
        unsub();
        synthPlaying.current = false;
        updatePlaying();
      }
      const finished = !ac.signal.aborted;
      if (speechAbort.current === ac) speechAbort.current = null;
      return finished;
    },
    [barge, basic, engine, sources, stopSpeech, updatePlaying],
  );

  // ---------- Listening ----------

  const startListening = useCallback(() => {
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
    detector.start(now());
    setTurn("listening");
    setAnnouncement("Listening. Answer out loud; pause or choose I'm done when you finish.");
  }, [detector, setTurn]);

  const speakThenListen = useCallback(
    async (text: string) => {
      setTurn("speaking");
      setAnnouncement("The interviewer is speaking.");
      const finished = await say(text);
      if (finished && turnRef.current === "speaking") startListening();
    },
    [say, setTurn, startListening],
  );

  const finishAnswer = useCallback(async () => {
    if (turnRef.current !== "listening") return;
    setTurn("sending");
    sentKey.current = opts.current.turnKey;
    setAnnouncement("Got it.");
    const rec = await micRef.current?.stopRecording();
    if (!rec) {
      startListening();
      return;
    }
    opts.current.onAnswer({ blob: rec.blob, durationMs: rec.durationMs, peakLevel: Math.min(1, detector.peak) });
  }, [detector, setTurn, startListening]);

  const handleEvents = useCallback(
    (events: EndpointEvent[]) => {
      for (const e of events) {
        if (e === "speech_start") {
          if (now() - lastActivity.current > VOICE_CONFIG.keepAliveMs) {
            lastActivity.current = now();
            opts.current.onActivity?.();
          }
        } else if (e === "end" || e === "cap") {
          void finishAnswer();
        } else if (e === "no_signal") {
          dispatchMic({ type: "no_signal" });
        } else if (e === "signal_back") {
          dispatchMic({ type: "signal" });
        } else if (e === "restart") {
          micRef.current?.startRecording();
        } else if (e === "still_there") {
          micRef.current?.discardRecording();
          setTurn("speaking");
          void say(STILL_THERE_LINE).then((finished) => {
            if (!finished || turnRef.current !== "speaking") return;
            if (micRef.current?.startRecording()) {
              detector.resume(now());
              setTurn("listening");
            }
          });
        }
      }
    },
    [detector, finishAnswer, say, setTurn],
  );

  // One loop while the mic is open: meter, barge-in while speaking, end-of-speech while listening.
  useEffect(() => {
    if (!micUsable(mic)) return;
    const timer = setInterval(() => {
      const m = micRef.current;
      if (!m) return;
      const level = m.level();
      micLevel.set(level);
      const t = now();
      if (turnRef.current === "speaking" && playingRef.current) {
        const out = engine().output.get();
        if (barge.push(level, Number.isNaN(out) ? 0.5 : out, t)) {
          stopSpeech();
          startListening();
          setAnnouncement("Listening.");
        }
      } else if (turnRef.current === "listening") {
        if (detector.hasSpeech && now() - lastActivity.current > VOICE_CONFIG.keepAliveMs) {
          lastActivity.current = now();
          opts.current.onActivity?.();
        }
        handleEvents(detector.push(level, t));
      }
    }, 33);
    return () => clearInterval(timer);
  }, [mic, micLevel, engine, barge, detector, handleEvents, startListening, stopSpeech]);

  // A new interviewer message in voice mode: speak it, then listen.
  useEffect(() => {
    if (!checked || mode !== "voice" || !o.ready || !o.message) return;
    if (spokenKey.current === o.turnKey) return;
    spokenKey.current = o.turnKey;
    let fired = false;
    const t = setTimeout(() => {
      fired = true;
      void speakThenListen(o.message);
    }, 0);
    return () => {
      clearTimeout(t);
      // Cancelled before it ran (a re-render changed a dependency): let the next run speak it.
      if (!fired && spokenKey.current === o.turnKey) spokenKey.current = null;
    };
  }, [checked, mode, o.ready, o.message, o.turnKey, speakThenListen]);

  // A send that failed (the room is ready again with the same message): wait for the candidate's choice.
  // A new message (a new turnKey) is not a failure: the effect above speaks it.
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
      speechAbort.current?.abort();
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
    void say(SOUND_CHECK_LINE).then(() => setSoundTest("played"));
  }, [engine, say]);

  const start = useCallback(
    (useBasic = false) => {
      engine().unlock();
      if (useBasic) {
        setBasic(true);
        kokoroRef.current?.dispose();
        kokoroRef.current = null;
      }
      stopSpeech();
      setSoundTest((s) => (s === "playing" ? "played" : s));
      void (micRef.current?.open ? Promise.resolve(true) : openMic()).then((ok) => {
        if (!ok) return;
        spokenKey.current = null;
        setChecked(true);
      });
    },
    [engine, openMic, stopSpeech],
  );

  const done = useCallback(() => void finishAnswer(), [finishAnswer]);

  const typeInstead = useCallback(() => {
    stopSpeech();
    micRef.current?.close();
    dispatchMic({ type: "reset" });
    micLevel.set(0);
    setTurn("idle");
    setMode("text");
    setAnnouncement("Typing mode. Type your answer in the box.");
  }, [micLevel, setMode, setTurn, stopSpeech]);

  const useVoice = useCallback(() => {
    setMode("voice");
    if (!checked) return; // the sound check comes first
    void openMic().then((ok) => {
      if (ok) startListening();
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
    basic,
    soundTest,
    announcement,
    allowMic,
    playTest,
    start,
    done,
    typeInstead,
    useVoice,
  };
}
