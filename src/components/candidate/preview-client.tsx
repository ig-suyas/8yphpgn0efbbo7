"use client";
// DEV ONLY: interactive wrappers that drive the presentational candidate views with fixtures.
// Nothing here calls an API.
import { useMemo, useState, type FormEvent } from "react";
import type { CandidateTurn } from "@/components/api";
import { createLevelStore } from "@/components/voice/logic/level";
import type { MicStatus } from "@/components/voice/logic/mic";
import { useVoiceRoom, type VoiceTurn } from "@/components/voice/use-voice-room";
import type { VoicePreviewState } from "./preview-states";
import { useSelfView } from "@/components/voice/use-self-view";
import { FIXTURE_FOLLOW_UP, FIXTURE_INTRO, FIXTURE_QUESTION } from "./fixtures";
import type { InterviewerState } from "./stage-types";
import { InterviewRoomView, type RoomNotice, type RoomPhase } from "./room-view";
import { StartView, type LevelId, type TrackOption } from "./start-view";

export function RoomPreview({
  turn,
  phase: initialPhase = "ready",
  notice = null,
  text: initialText = "",
  stageOverride,
  stageAvatar,
  frozen = false,
}: {
  turn: CandidateTurn;
  phase?: RoomPhase;
  notice?: RoomNotice;
  text?: string;
  stageOverride?: InterviewerState;
  stageAvatar?: boolean;
  /** Keep the given phase (for screenshots of the in-between states). */
  frozen?: boolean;
}) {
  const [phase, setPhase] = useState<RoomPhase>(initialPhase);
  const [view, setView] = useState(turn);
  const [text, setText] = useState(initialText);
  return (
    <InterviewRoomView
      phase={phase}
      message={view.message}
      progress={view.progress}
      text={text}
      notice={notice}
      stageOverride={stageOverride}
      stageAvatar={stageAvatar}
      onTextChange={setText}
      onSubmit={() => {
        if (frozen) return;
        setPhase("sending");
        setTimeout(() => setPhase("received"), 1600);
        setTimeout(() => {
          const next = view.message === FIXTURE_FOLLOW_UP.message ? FIXTURE_QUESTION : FIXTURE_FOLLOW_UP;
          setView({ ...next, progress: { ...view.progress, current: Math.min(view.progress.total, view.progress.current + (next === FIXTURE_QUESTION ? 1 : 0)) } });
          setText("");
          setPhase("ready");
        }, 2300);
      }}
    />
  );
}

export function StartPreview({ tracks, active = false }: { tracks: TrackOption[]; active?: boolean }) {
  const [trackId, setTrackId] = useState(tracks[0]?.id ?? "");
  const [level, setLevel] = useState<LevelId>("junior");
  const [resumeText, setResumeText] = useState("");
  return (
    <StartView
      tracks={tracks}
      trackId={trackId}
      level={level}
      resumeText={resumeText}
      busy={false}
      problem={null}
      active={active}
      onTrack={setTrackId}
      onLevel={setLevel}
      onResume={setResumeText}
      onSubmit={(e: FormEvent) => e.preventDefault()}
    />
  );
}

// ---------- Voice (phase 8) ----------

const noop = () => {};

export function VoicePreview({ state, turn = FIXTURE_QUESTION, stageAvatar }: { state: VoicePreviewState; turn?: CandidateTurn; stageAvatar?: boolean }) {
  const [text, setText] = useState("");
  const level = useMemo(() => createLevelStore(0.42), []);
  // The real self-view hook: the preview asks for the camera only when the toggle is pressed.
  const selfView = useSelfView();
  const sc = state.startsWith("soundcheck");
  const mic: MicStatus =
    state === "soundcheck"
      ? "idle"
      : state === "soundcheck-denied"
        ? "denied"
        : state === "voice-nosignal"
          ? "no_signal"
          : state === "voice-muted"
            ? "muted"
            : state === "voice-lost"
              ? "lost"
              : "ready";
  const speaking = state === "voice-speaking" || state === "voice-captions";
  const voiceTurn: VoiceTurn = speaking ? "speaking" : state === "voice-listening" || state === "voice-nosignal" || state === "voice-muted" ? "listening" : "idle";
  return (
    <InterviewRoomView
      phase={state === "voice-thinking" ? "sending" : "ready"}
      message={sc ? FIXTURE_INTRO.message : turn.message}
      progress={sc ? FIXTURE_INTRO.progress : turn.progress}
      text={text}
      notice={null}
      onTextChange={setText}
      onSubmit={noop}
      onLeave={async () => true}
      stageAvatar={stageAvatar}
      voice={{
        mode: state === "voice-unsupported" ? "text" : "voice",
        supported: state !== "voice-unsupported",
        check: sc ? { resuming: false, starting: state === "soundcheck-ready", speaking: state === "soundcheck-ready", onStart: noop } : undefined,
        turn: voiceTurn,
        playing: speaking,
        outputLevel: speaking || state === "soundcheck-ready" ? level : undefined,
        mic,
        micLevelValue: state === "voice-listening" || state === "soundcheck-ready" ? 0.42 : state === "voice-nosignal" ? 0 : 0.1,
        notice: state === "voice-failed" ? "send_failed" : null,
        caption: speaking ? turn.message.split(/(?<=[.?!])\s+/).at(-1) ?? "" : "",
        captionsForced: false,
        defaultCaptions: state === "voice-captions",
        onTypeInstead: noop,
        onListen: noop,
        onResend: noop,
        onUseVoice: noop,
        camera: { status: selfView.status, stream: selfView.stream, supported: selfView.supported, onToggle: selfView.toggle },
      }}
    />
  );
}

/** QA marks on <body> for the Playwright voice check (sizes and counts only, never audio). */
function qaMark(key: string, value: string) {
  document.body.dataset[key] = value;
}

/**
 * The real voice controller (mic, turn-taking, clips, Kokoro, streamed replies) with a fake server, so
 * the sound check and the listening flow can be exercised with a fake microphone. Nothing is uploaded:
 * only chunk sizes are exposed for QA.
 */
export function VoiceLivePreview({ stageAvatar }: { stageAvatar?: boolean }) {
  const script = [FIXTURE_INTRO, FIXTURE_QUESTION, FIXTURE_FOLLOW_UP];
  const [i, setI] = useState(0);
  const [turnKey, setTurnKey] = useState(1);
  const [phase, setPhase] = useState<RoomPhase>("ready");
  const [text, setText] = useState("");
  const [answers, setAnswers] = useState(0);
  const turn = script[Math.min(i, script.length - 1)];
  const voice = useVoiceRoom({
    interviewId: "preview-voice-live",
    message: turn.message,
    turnKey,
    ready: phase === "ready",
    onChunk: async (c) => {
      // The recording stays in this tab and is dropped; only its size is exposed for QA.
      qaMark("lastChunkBytes", String(c.blob.size));
      qaMark("lastChunkType", c.blob.type);
      qaMark("chunks", String(Number(document.body.dataset.chunks ?? 0) + 1));
      return "complete";
    },
    onAnswerEnd: (e) => {
      setAnswers((n) => n + 1);
      qaMark("lastAnswerParts", String(e.parts));
      setPhase("sending");
      // A fake streamed reply: the next fixture, sentence by sentence.
      const next = script[(i + 1) % script.length];
      setTimeout(() => {
        const sink = voice.reply();
        for (const s of next.message.split(/(?<=[.?!])\s+/)) sink.say(s);
        void sink.end({ message: next.message, done: false });
        setI((n) => (n + 1) % script.length);
        setTurnKey((k) => k + 1);
        setPhase("ready");
      }, 700);
    },
  });
  const loading = voice.supported === null;
  return (
    <div data-voice-live data-answers={answers} className="flex min-h-0 flex-1 flex-col">
      <InterviewRoomView
        phase={loading ? "loading" : phase}
        message={turn.message}
        progress={turn.progress}
        text={text}
        notice={null}
        onTextChange={setText}
        onSubmit={() => {
          setText("");
          setI((n) => (n + 1) % script.length);
          setTurnKey((k) => k + 1);
        }}
        stageAvatar={stageAvatar}
        onLeave={async () => {
          voice.hangUp();
          qaMark("left", "1");
          return true;
        }}
        voice={
          loading
            ? undefined
            : {
                mode: voice.mode,
                supported: !!voice.supported,
                check:
                  voice.mode === "voice" && !voice.checked
                    ? { resuming: false, starting: voice.starting, speaking: voice.soundTest === "playing", onStart: () => voice.start() }
                    : undefined,
                turn: voice.turn,
                playing: voice.playing,
                outputLevel: voice.outputLevel,
                mic: voice.mic,
                micLevel: voice.micLevel,
                notice: null,
                caption: voice.caption,
                captionsForced: voice.captionsForced,
                announcement: voice.announcement,
                onTypeInstead: voice.typeInstead,
                onListen: voice.useVoice,
                onResend: noop,
                onUseVoice: voice.useVoice,
              }
        }
      />
    </div>
  );
}
