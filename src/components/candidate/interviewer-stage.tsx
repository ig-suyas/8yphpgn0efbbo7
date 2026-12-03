"use client";
// InterviewerStage: the visual presence of the AI interviewer.
//
// STABLE INTERFACE (phase 7 replaces the inside with a 3D avatar, phase 8 feeds audioLevel):
//   state:       "idle" | "listening" | "thinking" | "speaking"
//   audioLevel?: number 0..1, the interviewer's current voice loudness while speaking.
//                When absent, "speaking" uses a gentle built-in pulse.
//   size?:       "lg" (desktop stage) | "sm" (compact mobile orb). Optional, presentation only.
//   className?:  sizing / placement from the parent. Optional.
// The component is decorative plus one accessible name ("AI interviewer, <state>"); it never
// shows text, scores or timers. Under prefers-reduced-motion it renders a still disc with a soft ring.
import * as m from "motion/react-m";
import { easeBrand } from "@/lib/motion";
import { useStillMotion } from "./motion";

export type InterviewerState = "idle" | "listening" | "thinking" | "speaking";

export interface InterviewerStageProps {
  state: InterviewerState;
  audioLevel?: number;
  size?: "lg" | "sm";
  className?: string;
}

export const STAGE_LABEL: Record<InterviewerState, string> = {
  idle: "Waiting",
  listening: "Listening",
  thinking: "Thinking",
  speaking: "Speaking",
};

const loop = (duration: number, delay = 0) => ({ duration, delay, repeat: Infinity, ease: "easeInOut" as const });

export function InterviewerStage({ state, audioLevel, size = "lg", className = "" }: InterviewerStageProps) {
  const reduce = useStillMotion();
  const level = audioLevel === undefined ? undefined : Math.min(1, Math.max(0, audioLevel));
  const still = Boolean(reduce);
  const rings = size === "lg" ? [0, 1, 2] : [0];

  // Body: breathes at idle, leans in while listening, steadies while thinking.
  const body = still
    ? { scale: 1 }
    : state === "idle"
      ? { scale: [1, 1.035, 1], transition: loop(6) }
      : state === "listening"
        ? { scale: [1.04, 1.055, 1.04], transition: loop(3.2) }
        : state === "thinking"
          ? { scale: [1, 0.985, 1], transition: loop(2.4) }
          : { scale: [1.02, 1.035, 1.02], transition: loop(1.8) };

  // Warm core: the coral accent. Pulses with the voice while speaking.
  const core = still
    ? { scale: 1, opacity: 0.95 }
    : state === "speaking"
      ? level !== undefined
        ? { scale: 1 + level * 0.45, opacity: 0.8 + level * 0.2, transition: { duration: 0.08, ease: "linear" as const } }
        : { scale: [1, 1.16, 1.04, 1.22, 1], opacity: [0.9, 1, 0.92, 1, 0.9], transition: loop(1.7) }
      : state === "thinking"
        ? { scale: [0.92, 1.02, 0.92], opacity: [0.7, 1, 0.7], transition: loop(1.4) }
        : state === "listening"
          ? { scale: 1.1, opacity: 1, transition: { duration: 0.56, ease: easeBrand } }
          : { scale: [1, 1.05, 1], opacity: [0.85, 1, 0.85], transition: loop(6) };

  const halo = still ? { opacity: 0.55 } : { opacity: state === "idle" ? 0.5 : state === "thinking" ? 0.7 : 0.85, transition: { duration: 0.56, ease: easeBrand } };

  return (
    <div role="img" aria-label={`AI interviewer, ${STAGE_LABEL[state].toLowerCase()}`} data-state={state} className={`relative aspect-square ${className}`}>
      {/* Soft warm light behind the presence. */}
      <m.div
        aria-hidden
        className="absolute inset-0 rounded-full"
        style={{ background: "radial-gradient(circle, rgb(255 107 74 / 0.22) 0%, rgb(255 107 74 / 0.08) 38%, rgb(255 107 74 / 0) 68%)" }}
        initial={false}
        animate={halo}
      />

      {/* Hairline rings: ripple outward while thinking, draw in while listening. */}
      {rings.map((i) => (
        <m.div
          key={`${state}-${i}`}
          aria-hidden
          className="absolute rounded-full border border-ink/10"
          style={{ inset: `${size === "lg" ? 8 + i * 6 : 4}%` }}
          initial={false}
          animate={
            still
              ? { scale: 1, opacity: 1 }
              : state === "thinking"
                ? { scale: [0.82, 1.12], opacity: [0, 0.9, 0], transition: { duration: 2.8, delay: i * 0.9, repeat: Infinity, ease: easeBrand } }
                : state === "listening"
                  ? { scale: 0.95, opacity: 1, transition: { duration: 0.56, ease: easeBrand } }
                  : { scale: 1, opacity: i === 0 ? 1 : 0.6, transition: { duration: 0.56, ease: easeBrand } }
          }
        />
      ))}

      {/* Body. */}
      <m.div
        aria-hidden
        className={`absolute rounded-full ${size === "lg" ? "inset-[24%]" : "inset-[14%]"} shadow-[inset_0_-10px_30px_rgb(16_35_28/0.08)]`}
        style={{ background: "radial-gradient(circle at 36% 30%, #f4f6f2 0%, #dce5dc 52%, #c6d3c7 100%)" }}
        initial={false}
        animate={body}
      >
        {/* Core. */}
        <m.div
          className={`absolute rounded-full ${size === "lg" ? "inset-[34%]" : "inset-[30%]"}`}
          style={{
            background: "radial-gradient(circle at 40% 35%, #ffb59f 0%, #ff8a6b 45%, #ff6b4a 100%)",
            boxShadow: "0 0 24px 6px rgb(255 107 74 / 0.28)",
          }}
          initial={false}
          animate={core}
        />
      </m.div>
    </div>
  );
}
