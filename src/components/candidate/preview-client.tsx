"use client";
// DEV ONLY: interactive wrappers that drive the presentational candidate views with fixtures.
// Nothing here calls an API.
import { useState, type FormEvent } from "react";
import type { CandidateTurn } from "@/components/api";
import { FIXTURE_FOLLOW_UP, FIXTURE_QUESTION } from "./fixtures";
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
