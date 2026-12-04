"use client";
// The voice interview as a video call (phase 8B, spec section 2). Two tiles only: the interviewer (the
// orb, whose ring follows its voice) and "You" (a mic-level ring, no camera). At most one status word
// under each tile. No cards, no instructions, no stacked messages, no "I'm done", no "Type instead" in
// the normal flow. Interviewer captions are off by default behind a small CC toggle and show only the
// current line, never the candidate's words. A quiet Leave control sits in the bottom bar.
//
// Before the first question the same call screen is the sound check: one short line and one button
// ("Start"), which asks for the mic, plays one line and begins. Typing appears only when the mic is
// blocked, missing or lost (then it is the calm main path) or a send failed.
// Presentational: the live room and the dev preview feed it.
import { Keyboard, Mic, MicOff, User } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Arrow, focusRing, primaryCta, quietButton } from "@/components/candidate/chrome";
import { InterviewerStage, type InterviewerState } from "@/components/candidate/interviewer-stage";
import type { LevelStore } from "./logic/level";
import { MIC_COPY, micUsable, type MicStatus } from "./logic/mic";

export type VoiceNotice = "send_failed" | null;

export interface CallCheck {
  /** A reload mid-interview: "Continue", and no test line. */
  resuming: boolean;
  /** Start was pressed: asking for the mic, playing the line. */
  starting: boolean;
  onStart: () => void;
}

export interface CallViewProps {
  stage: InterviewerState;
  /** The interviewer's live loudness while its audio plays. */
  stageLevel?: LevelStore;
  stageAvatar?: boolean;
  /** The message, for the orb's rhythm when there is no audio level. */
  speechText: string;
  mic: MicStatus;
  micLevel?: LevelStore;
  /** Static level for previews. */
  micLevelValue?: number;
  /** "Question n of N" (or "Introduction"); null hides it (sound check). */
  progressText: string | null;
  /** The interviewer's current line. */
  caption: string;
  /** A line could not be voiced, or there is no voice: captions are on and the toggle is hidden. */
  captionsForced: boolean;
  /** Before the first question. */
  check?: CallCheck;
  notice: VoiceNotice;
  /** Short status for screen readers (state changes only, never speech content). */
  announcement?: string;
  onTypeInstead: () => void;
  /** Open the mic and listen again (after a mic problem). */
  onListen: () => void;
  /** Send the same recording again after a failed send. */
  onResend: () => void;
  /** The Leave control (absent in previews that do not need it). */
  leave?: ReactNode;
  /** Dev preview only: start with captions on. */
  defaultCaptions?: boolean;
}

const noopSubscribe = () => () => {};
const IDLE = -1;

/** The orb, fed by the interviewer's live loudness (only this re-renders at ~30 Hz). */
function LiveOrb({ level, ...props }: { level?: LevelStore; state: InterviewerState; speechText: string; avatar?: boolean; className: string }) {
  const v = useSyncExternalStore(
    level?.subscribe ?? noopSubscribe,
    () => {
      const x = level?.get() ?? Number.NaN;
      return Number.isFinite(x) ? x : IDLE;
    },
    () => IDLE,
  );
  return <InterviewerStage {...props} size="lg" audioLevel={v === IDLE ? undefined : v} />;
}

/** The candidate's own tile: a soft ring that grows with their voice (updated on the DOM, no re-render). */
function MicRing({ store, value, live, off }: { store?: LevelStore; value?: number; live: boolean; off: boolean }) {
  const ring = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const paint = (v: number) => {
      const el = ring.current;
      if (!el) return;
      const level = live ? Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0)) : 0;
      el.style.transform = `scale(${1 + Math.min(0.38, level * 1.1)})`;
      el.style.opacity = String(live ? Math.min(1, level * 3) : 0);
    };
    if (!store) {
      paint(value ?? 0);
      return;
    }
    paint(store.get());
    return store.subscribe(() => paint(store.get()));
  }, [store, value, live]);
  return (
    <span className="relative flex size-24 items-center justify-center sm:size-28">
      <span
        ref={ring}
        aria-hidden
        className="absolute inset-0 rounded-full bg-sage-ink/15 transition-[transform,opacity] duration-75 ease-out motion-reduce:transition-none"
        style={{ transform: "scale(1)", opacity: 0 }}
      />
      <span className="relative flex size-full items-center justify-center rounded-full bg-sage text-sage-ink ring-1 ring-line">
        {off ? <MicOff aria-hidden size={30} strokeWidth={1.75} /> : <User aria-hidden size={36} strokeWidth={1.75} />}
      </span>
    </span>
  );
}

function Tile({ name, status, active, tile, compact, children }: { name: string; status: string; active: boolean; tile: "interviewer" | "you"; compact: boolean; children: ReactNode }) {
  return (
    <figure data-tile={tile} data-status={status || "none"} className="flex min-w-0 flex-col">
      <div
        className={`relative flex ${compact ? "aspect-[2/1]" : "aspect-[16/9]"} items-center justify-center overflow-hidden rounded-2xl border bg-white/55 transition-[border-color,box-shadow] duration-300 ease-brand sm:aspect-[4/3] ${
          active ? "border-sage-ink/45 ring-[3px] ring-sage-ink/15" : "border-line"
        }`}
      >
        {children}
        <figcaption className="absolute bottom-3 left-3 rounded-pill bg-paper/90 px-2.5 py-1 text-xs font-medium text-ink">{name}</figcaption>
      </div>
      {/* One status word at most. The height is reserved so the layout never jumps. */}
      <p className="mt-1.5 h-5 text-center text-sm text-ink-soft">{status}</p>
    </figure>
  );
}

function Panel({ title, body, children }: { title: string; body?: string; children: ReactNode }) {
  return (
    <div role="status" className="w-full max-w-[34rem] rounded-xl bg-sage px-5 py-4 text-sage-ink">
      <p className="font-medium">{title}</p>
      {body ? <p className="mt-1 text-sm leading-relaxed">{body}</p> : null}
      <div className="mt-4 flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-end">{children}</div>
    </div>
  );
}

export function interviewerStatus(stage: InterviewerState): string {
  return stage === "speaking" ? "Speaking" : stage === "listening" ? "Listening" : stage === "thinking" ? "Thinking" : "";
}

export function youStatus(mic: MicStatus): string {
  if (mic === "muted") return "Muted";
  if (mic === "no_signal") return "No sound";
  if (mic === "denied" || mic === "no_device" || mic === "lost") return "Mic off";
  return "";
}

export function CallView(p: CallViewProps) {
  const [captionsOn, setCaptionsOn] = useState(p.defaultCaptions ?? false);
  const showCaptions = p.captionsForced || captionsOn;
  const micTrouble = p.mic === "denied" || p.mic === "no_device" || p.mic === "lost" ? MIC_COPY[p.mic] : null;
  const live = micUsable(p.mic);
  const failed = p.notice === "send_failed";
  // Something below the tiles: on phones the tiles get shorter so it fits without scrolling.
  const compact = !!micTrouble || failed || (showCaptions && !p.check);

  let panel: ReactNode = null;
  if (micTrouble) {
    panel = (
      <Panel title={micTrouble.title} body={micTrouble.body}>
        <button type="button" onClick={p.onListen} className={`${quietButton} self-center text-sage-ink sm:self-auto`}>
          <Mic aria-hidden size={16} strokeWidth={2} />
          Try again
        </button>
        <button type="button" onClick={p.onTypeInstead} className={primaryCta}>
          <Keyboard aria-hidden size={18} strokeWidth={2} />
          Type my answers instead
        </button>
      </Panel>
    );
  } else if (failed) {
    panel = (
      <Panel title="Not sent yet." body="Your interview is safe. Send that answer again, or type it instead.">
        <button type="button" onClick={p.onTypeInstead} className={`${quietButton} self-center text-sage-ink sm:self-auto`}>
          <Keyboard aria-hidden size={16} strokeWidth={2} />
          Type instead
        </button>
        <button type="button" onClick={p.onResend} className={primaryCta}>
          Send again
          <Arrow />
        </button>
      </Panel>
    );
  } else if (p.check) {
    panel = (
      <div data-sound-check className="flex max-w-[34rem] flex-col items-center gap-5 text-center">
        <p className="text-base leading-relaxed text-ink-soft">
          {p.check.resuming
            ? "Welcome back. Press continue to pick up where you left off."
            : "You'll talk with an AI interviewer. Your voice is turned into text for the reviewer; the audio isn't saved. Headphones help it hear you clearly."}
        </p>
        <button type="button" onClick={p.check.onStart} disabled={p.check.starting} className={primaryCta}>
          {p.check.starting ? "Starting…" : p.check.resuming ? "Continue" : "Start"}
          {p.check.starting ? null : <Arrow />}
        </button>
      </div>
    );
  }

  return (
    <div data-call data-stage={p.stage} data-mic={p.mic} data-captions={showCaptions ? "on" : "off"} className="flex min-h-0 flex-1 flex-col">
      <p className="sr-only" role="status" aria-live="polite">
        {p.announcement}
      </p>
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center-safe gap-4 overflow-y-auto px-4 py-4 sm:gap-6 sm:px-8 lg:py-10">
        <div className="grid w-full max-w-[62rem] grid-cols-1 gap-4 sm:grid-cols-2 sm:gap-5">
          <Tile tile="interviewer" name="AI interviewer" status={interviewerStatus(p.stage)} active={p.stage === "speaking"} compact={compact}>
            <LiveOrb level={p.stageLevel} state={p.stage} speechText={p.speechText} avatar={p.stageAvatar} className="w-[min(13rem,46%)] sm:w-[min(15rem,58%)]" />
          </Tile>
          <Tile tile="you" name="You" status={youStatus(p.mic)} active={p.stage === "listening" && live} compact={compact}>
            <MicRing store={p.micLevel} value={p.micLevelValue} live={live} off={!!micTrouble} />
          </Tile>
        </div>

        {showCaptions && !p.check ? (
          <p data-caption aria-live="polite" className="min-h-[3.5rem] w-full max-w-[46rem] text-balance text-center font-display text-lg leading-snug text-ink sm:text-xl">
            {p.caption}
          </p>
        ) : null}

        {panel}
      </div>

      <div className="flex shrink-0 items-center justify-between gap-3 border-t border-line px-4 pb-[max(env(safe-area-inset-bottom),0.5rem)] pt-2 sm:px-6">
        <p className="tnum min-w-0 truncate text-sm text-ink-soft">{p.progressText ?? ""}</p>
        <div className="flex shrink-0 items-center gap-1">
          {p.captionsForced || p.check ? null : (
            <button
              type="button"
              aria-pressed={captionsOn}
              aria-label="Captions"
              title={captionsOn ? "Hide captions" : "Show captions"}
              onClick={() => setCaptionsOn((v) => !v)}
              className={`inline-flex min-h-11 min-w-11 items-center justify-center rounded-md px-2 text-xs font-semibold tracking-wide transition-colors duration-150 ease-brand ${
                captionsOn ? "bg-ink text-paper" : "text-ink hover:bg-ink/5"
              } ${focusRing}`}
            >
              CC
            </button>
          )}
          {p.leave}
        </div>
      </div>
    </div>
  );
}
