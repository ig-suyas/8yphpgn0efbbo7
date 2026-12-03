"use client";
// InterviewerStage: the visual presence of the AI interviewer in the interview room.
//
// STABLE INTERFACE (phase 8 feeds audioLevel):
//   state:       "idle" | "listening" | "thinking" | "speaking"
//   audioLevel?: number 0..1, the interviewer's current voice loudness while speaking. When given it
//                drives the lip sync and takes priority over speechText.
//   speechText?: the message being spoken; gives the mouth a syllable rhythm when there is no audio.
//   size?:       "lg" (desktop stage) | "sm" (compact mobile bubble). Optional, presentation only.
//   className?:  sizing / placement from the parent. Optional.
//   avatar?:     dev preview only: force the 3D avatar on/off regardless of the flag.
//   avatarConfig?: optional look overrides (see src/components/avatar/config.ts).
//   avatarDebug?:  dev preview only: freeze time / force mouth, gesture, expression.
//
// Inside: the 3D avatar (three.js, loaded lazily through next/dynamic with ssr:false) when the
// NEXT_PUBLIC_INTERVIEWER_AVATAR flag is on and WebGL works; otherwise, and whenever the avatar fails
// or throws, the coded orb, silently. The wrapper keeps one accessible name ("AI interviewer, <state>");
// the canvas is decorative. It never shows text, scores or timers, and nothing in it reacts to the
// quality of an answer: only `state` drives it.
import dynamic from "next/dynamic";
import { Component, useState, useSyncExternalStore, type ReactNode } from "react";
import type { AvatarConfig } from "@/components/avatar/config";
import { avatarFlagOn, chooseStageMode, hasWebGL } from "@/components/avatar/logic/support";
import type { AvatarDebug } from "@/components/avatar/logic/types";
import { InterviewerOrb } from "./interviewer-orb";
import { useStillMotion } from "./motion";
import { STAGE_LABEL, type InterviewerState } from "./stage-types";

export { STAGE_LABEL, type InterviewerState } from "./stage-types";

export interface InterviewerStageProps {
  state: InterviewerState;
  audioLevel?: number;
  speechText?: string;
  size?: "lg" | "sm";
  className?: string;
  avatar?: boolean;
  avatarConfig?: Partial<AvatarConfig>;
  avatarDebug?: AvatarDebug & { reducedMotion?: boolean };
}

const AvatarCanvas = dynamic(() => import("@/components/avatar/avatar-canvas"), { ssr: false, loading: () => null });

// WebGL support does not change during a page's life: probe once, lazily, on the client.
let webglCache: boolean | null = null;
const noopSubscribe = () => () => {};
const readWebGL = () => (webglCache ??= hasWebGL());

/** Catches a render-time throw from the avatar and reports it, so the stage can fall back to the orb. */
class AvatarBoundary extends Component<{ onError: (e: unknown) => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    this.props.onError(error);
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

export function InterviewerStage({ state, audioLevel, speechText, size = "lg", className = "", avatar, avatarConfig, avatarDebug }: InterviewerStageProps) {
  const still = useStillMotion();
  const reduce = avatarDebug?.reducedMotion ?? still;
  const enabled = avatar ?? avatarFlagOn();
  const webgl = useSyncExternalStore(noopSubscribe, () => (enabled ? readWebGL() : false), () => null);
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);
  const mode = chooseStageMode({ enabled, webgl, failed });
  const level = audioLevel === undefined ? undefined : Math.min(1, Math.max(0, audioLevel));
  const label = `AI interviewer, ${STAGE_LABEL[state].toLowerCase()}`;

  if (mode === "orb") {
    return (
      <div role="img" aria-label={label} data-state={state} data-renderer="orb" className={`relative aspect-square ${className}`}>
        <InterviewerOrb bare state={state} audioLevel={level} size={size} className="absolute inset-0" />
      </div>
    );
  }

  const lg = size === "lg";
  return (
    <div
      role="img"
      aria-label={label}
      data-state={state}
      data-renderer="avatar"
      data-ready={ready ? "true" : "false"}
      className={`relative aspect-square ${lg ? "" : "overflow-hidden rounded-full bg-sage ring-1 ring-line"} ${className}`}
    >
      {/* A soft sage disc behind her shoulders; the whole stage fades out at the bottom (nothing below the stomach). */}
      <div aria-hidden className={`absolute inset-0 ${lg ? "avatar-fade" : ""}`}>
        {lg ? <div className="absolute inset-x-[9%] top-[5%] aspect-square rounded-full bg-sage/80" /> : null}
        <div className={`absolute inset-0 transition-opacity duration-500 ease-brand ${ready ? "opacity-100" : "opacity-0"}`}>
          {webgl ? (
            <AvatarBoundary onError={() => setFailed(true)}>
              <AvatarCanvas
                state={state}
                audioLevel={level}
                speechText={speechText}
                reducedMotion={reduce}
                framing={lg ? "bust" : "portrait"}
                config={avatarConfig}
                debug={avatarDebug}
                onReady={() => setReady(true)}
                onFail={() => setFailed(true)}
              />
            </AvatarBoundary>
          ) : null}
        </div>
      </div>
    </div>
  );
}
