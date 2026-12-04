"use client";
// Presentational interview room. The live container (src/app/interview/interview-room.tsx) owns all
// logic (idempotency, retries, keep-alive, integrity signals); the dev preview feeds fixtures.
//
// What the candidate can see here, by design: the current interviewer message, their own answer box,
// a quiet "Question n of N" progress line, and calm notices. Never a history list, scores, flags,
// signals, rubric, timers, or red/error colors. A follow-up looks exactly like any other message.
//
// Voice mode (phase 8B): the room is a video call (src/components/voice/call-view.tsx): two tiles, one
// status word each, captions off by default, a quiet Leave. The message is not shown as text unless the
// candidate turns captions on. Before the first question the call screen is the sound check (one
// button). Typing mode keeps the phase 6 layout (message + answer box) and gains the same Leave.
import * as m from "motion/react-m";
import { Mic } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ClipboardEvent } from "react";
import type { LevelStore } from "@/components/voice/logic/level";
import { CallView, type CallCamera, type CallCheck, type VoiceNotice } from "@/components/voice/call-view";
import { MIC_COPY, type MicStatus } from "@/components/voice/logic/mic";
import type { VoiceTurn } from "@/components/voice/use-voice-room";
import { easeBrand } from "@/lib/motion";
import { Arrow, focusRing, Notice, primaryCta, quietButton, secondaryCta } from "./chrome";
import { InterviewerStage, STAGE_LABEL, type InterviewerStageProps, type InterviewerState } from "./interviewer-stage";
import { LeaveControl } from "./leave-control";

export type RoomPhase = "loading" | "ready" | "sending" | "received";
export type RoomNotice = "retrying" | "failed" | "moved_on" | "load_failed" | null;

/** Voice mode wiring for the room (phase 8). Absent = typing only, exactly as in phase 6. */
export interface RoomVoice {
  mode: "voice" | "text";
  /** false: this browser can't do voice; typing only, with a calm one-line note. */
  supported: boolean;
  /** Voice mode, before the first question: the call screen is the sound check. */
  check?: CallCheck & { /** The test line is playing. */ speaking: boolean };
  turn: VoiceTurn;
  /** Interviewer audio is actually playing. */
  playing: boolean;
  /** Interviewer loudness for the stage (NaN when no Web Audio plays). */
  outputLevel?: LevelStore;
  mic: MicStatus;
  micLevel?: LevelStore;
  /** Static mic level for previews. */
  micLevelValue?: number;
  notice: VoiceNotice;
  /** The interviewer's current line, for captions. */
  caption: string;
  captionsForced: boolean;
  announcement?: string;
  onTypeInstead: () => void;
  onListen: () => void;
  onResend: () => void;
  /** Switch from typing back to voice. */
  onUseVoice?: () => void;
  /** Dev preview only: captions start on. */
  defaultCaptions?: boolean;
  /** The candidate's optional self-view camera (local only). */
  camera?: CallCamera;
}

export interface RoomViewProps {
  phase: RoomPhase;
  /** The current interviewer message (empty while loading). */
  message: string;
  progress: { current: number; total: number };
  text: string;
  notice: RoomNotice;
  onTextChange: (value: string) => void;
  onPaste?: (e: ClipboardEvent<HTMLTextAreaElement>) => void;
  onSubmit: () => void;
  /** Forces the stage state (dev preview only). */
  stageOverride?: InterviewerState;
  /** Forces the 3D avatar on or off regardless of the flag (dev preview only). */
  stageAvatar?: boolean;
  voice?: RoomVoice;
  /** Leave the interview (after a confirm). Resolves false when the request failed. */
  onLeave?: () => Promise<boolean>;
}

/** Same as the API's text limit; near it we show a soft hint, never a red counter. */
export const ANSWER_MAX = 6000;
const SOFT_HINT_AT = 5400;

export function progressLabel(p: { current: number; total: number }): string {
  return p.current === 0 ? "Introduction" : `Question ${p.current} of ${p.total}`;
}

export function ProgressDots({ progress, className = "" }: { progress: { current: number; total: number }; className?: string }) {
  const total = Math.max(0, Math.min(20, progress.total));
  return (
    <div className={`flex items-center gap-3 ${className}`}>
      <ol aria-hidden className="flex items-center gap-1.5">
        {Array.from({ length: total }, (_, i) => {
          const n = i + 1;
          const done = n < progress.current;
          const active = n === progress.current;
          return (
            <li
              key={n}
              className={`h-1.5 rounded-full transition-all duration-300 ease-brand ${
                active ? "w-5 bg-coral" : done ? "w-1.5 bg-ink/70" : "w-1.5 bg-ink/15"
              }`}
            />
          );
        })}
      </ol>
      <p className="tnum text-sm text-ink-soft">{progressLabel(progress)}</p>
    </div>
  );
}

function useSpeaking(message: string, active: boolean): boolean {
  // The interviewer "speaks" for a moment when a new message arrives (phase 8 replaces this with audio).
  const [speakingFor, setSpeakingFor] = useState<string | null>(null);
  useEffect(() => {
    if (!active || !message) return;
    const words = message.split(/\s+/).length;
    const ms = Math.min(5200, 900 + words * 130);
    const start = setTimeout(() => setSpeakingFor(message), 0);
    const stop = setTimeout(() => setSpeakingFor(null), ms);
    return () => {
      clearTimeout(start);
      clearTimeout(stop);
    };
  }, [message, active]);
  return active && speakingFor === message;
}

const noopSubscribe = () => () => {};
// -1 stands for "no audio" (the store uses NaN): React compares server snapshots with !==, and NaN !== NaN.
const IDLE = -1;
const idle = () => IDLE;

/** The stage, fed by the interviewer's live loudness while audio plays (only this re-renders ~30 Hz). */
function LiveStage({ level, ...props }: Omit<InterviewerStageProps, "audioLevel"> & { level?: LevelStore }) {
  const v = useSyncExternalStore(
    level?.subscribe ?? noopSubscribe,
    () => {
      const x = level?.get() ?? Number.NaN;
      return Number.isFinite(x) ? x : IDLE;
    },
    idle,
  );
  return <InterviewerStage {...props} audioLevel={v === IDLE ? undefined : v} />;
}

function useShortcutLabel(): string {
  const [mac, setMac] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setMac(/Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent)), 0);
    return () => clearTimeout(t);
  }, []);
  return mac ? "⌘" : "Ctrl";
}

function ThinkingDots() {
  return (
    <span aria-hidden className="ml-1 inline-flex gap-1 align-middle">
      {[0, 1, 2].map((i) => (
        <m.span
          key={i}
          className="size-1 rounded-full bg-ink-soft"
          animate={{ opacity: [0.25, 1, 0.25] }}
          transition={{ duration: 1.2, delay: i * 0.18, repeat: Infinity, ease: "easeInOut" }}
        />
      ))}
    </span>
  );
}

export function InterviewRoomView({ phase, message, progress, text, notice, onTextChange, onPaste, onSubmit, stageOverride, stageAvatar, voice, onLeave }: RoomViewProps) {
  const busy = phase === "sending" || phase === "received";
  const ready = phase === "ready";
  const voiceMode = voice?.mode === "voice";
  const [focused, setFocused] = useState(false);
  const speaking = useSpeaking(message, ready && !voiceMode);
  const shortcut = useShortcutLabel();
  const boxRef = useRef<HTMLTextAreaElement>(null);
  const formRef = useRef<HTMLFormElement>(null);

  const stage: InterviewerState = stageOverride ?? (busy ? "thinking" : phase === "loading" ? "idle" : speaking ? "speaking" : focused ? "listening" : "idle");
  const leave = onLeave ? <LeaveControl onLeave={onLeave} /> : null;

  // Auto-grow the answer box with its content, up to a cap (then it scrolls).
  useLayoutEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, Math.round(window.innerHeight * 0.4))}px`;
  }, [text, busy]);

  // When a new message is ready, put the caret back in the box (desktop pointers only, so a phone
  // keyboard does not jump up over the question).
  useEffect(() => {
    if (!ready || !message || voiceMode) return;
    if (window.matchMedia?.("(pointer: fine)").matches) boxRef.current?.focus({ preventScroll: true });
  }, [ready, message, voiceMode]);

  if (notice === "load_failed") {
    return (
      <div className="mx-auto w-full max-w-[640px] px-6 py-16">
        <Notice
          action={
            <button type="button" onClick={() => window.location.reload()} className={`${secondaryCta} min-h-11 text-sm`}>
              Refresh
            </button>
          }
        >
          We couldn&apos;t load your interview just now. Please refresh the page in a moment.
        </Notice>
      </div>
    );
  }

  if (voiceMode) {
    // Listening wins: "playing" is held briefly after audio ends (no flicker between sentences), and a barge-in stops it at once.
    const check = phase === "loading" ? undefined : voice.check;
    const callStage: InterviewerState =
      stageOverride ??
      (check
        ? check.speaking
          ? "speaking"
          : "idle"
        : busy || notice === "retrying"
          ? "thinking"
          : phase === "loading"
            ? "idle"
            : voice.turn === "listening"
              ? "listening"
              : voice.playing
                ? "speaking"
                : "idle");
    return (
      <CallView
        stage={callStage}
        stageLevel={callStage === "speaking" ? voice.outputLevel : undefined}
        stageAvatar={stageAvatar}
        speechText={message}
        mic={voice.mic}
        micLevel={voice.micLevel}
        micLevelValue={voice.micLevelValue}
        progressText={check || phase === "loading" ? null : progressLabel(progress)}
        caption={voice.caption}
        captionsForced={voice.captionsForced}
        check={check}
        notice={busy ? null : voice.notice}
        announcement={voice.announcement}
        onTypeInstead={voice.onTypeInstead}
        onListen={voice.onListen}
        onResend={voice.onResend}
        leave={check ? null : leave}
        defaultCaptions={voice.defaultCaptions}
        camera={voice.camera}
      />
    );
  }

  const status =
    notice === "retrying" ? (
      "One moment…"
    ) : busy ? (
      <>
        Got it
        <ThinkingDots />
      </>
    ) : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col lg:grid lg:grid-cols-[5fr_7fr]">
      {/* Desktop stage. */}
      <aside aria-label="Interviewer" className="relative hidden flex-col items-center justify-center gap-8 border-r border-line px-10 lg:flex">
        <LiveStage state={stage} speechText={message} avatar={stageAvatar} size="lg" className="w-[min(24rem,32vw)]" />
        <div className="text-center">
          <p className="font-display text-lg text-ink">Your interviewer</p>
          <p className="mt-1 text-sm text-ink-soft">An AI · {STAGE_LABEL[stage].toLowerCase()}</p>
        </div>
        {leave ? <div className="absolute bottom-6 left-6">{leave}</div> : null}
      </aside>

      {/* Mobile: compact orb + progress. */}
      <div className="flex shrink-0 items-center gap-3 border-b border-line px-6 py-3 lg:hidden">
        <LiveStage state={stage} speechText={message} avatar={stageAvatar} size="sm" className="w-14" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-ink">AI interviewer</p>
          <p className="text-xs text-ink-soft">{STAGE_LABEL[stage]}</p>
        </div>
        <p className="tnum text-sm text-ink-soft">{progressLabel(progress)}</p>
        {leave ? <div className="-mr-3 shrink-0">{leave}</div> : null}
      </div>

      <section aria-label="Conversation" className="flex min-h-0 flex-1 flex-col lg:justify-center lg:overflow-y-auto lg:px-14 lg:py-12 xl:px-20">
        <div className="lg:mx-0 lg:w-full lg:max-w-[40rem]">
          <ProgressDots progress={progress} className="mb-10 hidden lg:flex" />
        </div>

        {/* The message: the one thing to read. Announced politely to screen readers. */}
        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-8 lg:flex-none lg:overflow-visible lg:p-0">
          <div aria-live="polite" aria-atomic="true" className="lg:max-w-[40rem]">
            {phase === "loading" ? (
              <div role="status" aria-label="Loading your interview" className="space-y-3">
                <div className="skeleton h-7 w-11/12" />
                <div className="skeleton h-7 w-9/12" />
                <div className="skeleton h-7 w-5/12" />
              </div>
            ) : (
              <m.p
                key={message}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: busy ? 0.7 : 1, y: 0 }}
                transition={{ ease: easeBrand, duration: 0.56 }}
                className="whitespace-pre-line font-display text-[1.5rem] leading-[1.35] tracking-[-0.01em] text-ink sm:text-[1.75rem] lg:text-[1.95rem]"
              >
                {message}
              </m.p>
            )}
          </div>
        </div>

        {/* Answer box: pinned to the bottom on mobile, under the message on desktop. */}
        <form
          ref={formRef}
          className="shrink-0 border-t border-line bg-paper px-6 pb-[max(env(safe-area-inset-bottom),0.75rem)] pt-3 lg:mt-10 lg:max-w-[40rem] lg:border-0 lg:bg-transparent lg:p-0"
          onSubmit={(e) => {
            e.preventDefault();
            if (ready) onSubmit();
          }}
        >
          {notice === "failed" || notice === "moved_on" ? (
            <div className="mb-3">
              <Notice
                action={
                  notice === "moved_on" ? (
                    <button type="button" onClick={() => window.location.reload()} className={`${secondaryCta} min-h-11 text-sm`}>
                      Refresh
                    </button>
                  ) : undefined
                }
              >
                {notice === "moved_on"
                  ? "The interview moved on. Refresh the page to see the current question."
                  : "That didn't go through. Your answer is still here, so you can try again."}
              </Notice>
            </div>
          ) : null}

          {voice && !voice.supported ? <p className="mb-2 text-sm text-ink-soft">{MIC_COPY.unsupported.title} {MIC_COPY.unsupported.body}</p> : null}
          <label htmlFor="answer" className="sr-only">
            Your answer
          </label>
          <div className="relative">
            <textarea
              id="answer"
              ref={boxRef}
              name="answer"
              value={busy ? "" : text}
              onChange={(e) => onTextChange(e.target.value)}
              onPaste={onPaste}
              onFocus={() => setFocused(true)}
              onBlur={() => setFocused(false)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  if (ready) formRef.current?.requestSubmit();
                }
              }}
              rows={3}
              maxLength={ANSWER_MAX}
              disabled={!ready}
              aria-describedby="answer-hint"
              placeholder={busy ? "" : "Type your answer"}
              className={`block max-h-[40vh] min-h-[6.5rem] w-full resize-none rounded-lg border border-line bg-white px-4 py-3.5 text-base leading-relaxed text-ink shadow-sm transition-[border-color,box-shadow] duration-150 ease-brand placeholder:text-ink-soft hover:border-ink/25 focus:border-ink/40 focus:outline-none focus-visible:ring-2 focus-visible:ring-ink/15 disabled:bg-white/60 disabled:shadow-none lg:min-h-[8.5rem]`}
            />
            {busy ? (
              // The box has cleared; a calm acknowledgement sits where the answer was (the status line below announces it).
              <m.div
                aria-hidden
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ ease: easeBrand, duration: 0.28 }}
                className="pointer-events-none absolute inset-0 flex items-center gap-3 px-5 text-lg text-ink"
              >
                <span className="font-display">{notice === "retrying" ? "One moment…" : "Got it."}</span>
                <ThinkingDots />
              </m.div>
            ) : null}
          </div>

          <div className="mt-3 flex items-center justify-between gap-4">
            <p id="answer-hint" role="status" className={`min-w-0 text-sm text-ink-soft ${busy ? "sr-only" : ""}`}>
              {status ?? (text.length >= SOFT_HINT_AT ? "You're close to the space for one answer." : (
                <span className="hidden sm:inline">
                  <kbd className="rounded border border-line bg-white px-1.5 py-0.5 font-sans text-xs text-ink-soft">{shortcut}</kbd>{" "}
                  <kbd className="rounded border border-line bg-white px-1.5 py-0.5 font-sans text-xs text-ink-soft">Enter</kbd> to send
                </span>
              ))}
            </p>
            {voice?.supported && voice.onUseVoice && !busy ? (
              <button type="button" onClick={voice.onUseVoice} className={`${quietButton} ml-auto shrink-0`}>
                <Mic aria-hidden size={16} strokeWidth={2} />
                <span>
                  Answer out loud<span className="sr-only"> instead of typing</span>
                </span>
              </button>
            ) : null}
            <button type="submit" disabled={!ready} className={`${primaryCta} ${voice?.supported && voice.onUseVoice && !busy ? "" : "ml-auto"} shrink-0 ${focusRing}`}>
              {phase === "sending" ? "Sending" : notice === "failed" ? "Try again" : "Send"}
              <Arrow />
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
