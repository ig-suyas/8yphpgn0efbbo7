"use client";
// The answer area in voice mode. It never shows any text of what the candidate said: while they speak
// there is only "Listening" and a soft level indicator; afterwards "Got it" and the thinking dots,
// exactly as in typing mode. "Type instead" is always visible. Mic trouble is calm sage copy. The one
// primary button always fits the moment (I'm done / Start answering / Send again / Try again), or is absent.
import { Keyboard, Mic, MicOff, Volume2 } from "lucide-react";
import type { ReactNode } from "react";
import { Arrow, Notice, primaryCta } from "@/components/candidate/chrome";
import { LevelMeter } from "./level-meter";
import type { LevelStore } from "./logic/level";
import { MIC_COPY, type MicStatus } from "./logic/mic";
import { quietButton } from "./sound-check";
import type { VoiceTurn } from "./use-voice-room";

export type VoiceNotice = "send_failed" | null;

export interface VoiceDockProps {
  turn: VoiceTurn;
  playing: boolean;
  /** The room is sending / has received (the "Got it" moment). */
  busy: boolean;
  /** "One moment…" while an answer is being retried. */
  retrying: boolean;
  mic: MicStatus;
  micLevel?: LevelStore;
  micLevelValue?: number;
  notice: VoiceNotice;
  /** Short status for screen readers (state changes only, never speech content). */
  announcement?: string;
  thinkingDots: ReactNode;
  onDone: () => void;
  onTypeInstead: () => void;
  /** Open the mic and listen (after a problem, or to answer without waiting). */
  onListen: () => void;
  /** Send the same recording again after a failed send. */
  onResend: () => void;
}

function Status({ title, body, lead }: { title: ReactNode; body?: string; lead?: ReactNode }) {
  return (
    <div className="flex items-center gap-4">
      {lead ? <span className="flex size-11 shrink-0 items-center justify-center rounded-full bg-sage">{lead}</span> : null}
      <div className="min-w-0">
        <p className="font-display text-lg text-ink">{title}</p>
        {body ? <p className="mt-0.5 text-sm leading-relaxed text-ink-soft">{body}</p> : null}
      </div>
    </div>
  );
}

export function VoiceDock(p: VoiceDockProps) {
  const listening = p.turn === "listening" && !p.busy;
  const failed = p.notice === "send_failed" && !p.busy;
  const canRetryMic = p.mic === "denied" || p.mic === "no_device" || p.mic === "lost";
  // Non-blocking mic hints (the mic may still be listening): a sage notice above the card.
  const hint = !p.busy && !failed && !canRetryMic && (p.mic === "muted" || p.mic === "no_signal") ? MIC_COPY[p.mic] : null;
  const speaking = p.playing || p.turn === "speaking";

  // One message in the card, and one primary action that fits the moment (never a dead, disabled button).
  let body: ReactNode;
  let action: ReactNode = null;
  if (p.busy) {
    body = <Status title={<span className="flex items-center gap-3">{p.retrying ? "One moment…" : "Got it."}{p.thinkingDots}</span>} />;
  } else if (listening) {
    body = (
      <Status
        lead={<LevelMeter store={p.micLevel} value={p.micLevelValue} size="sm" />}
        title="Listening"
        body="Take your time; pauses are fine. When you finish, stop talking for a moment or choose I'm done."
      />
    );
    action = (
      <button type="button" onClick={p.onDone} className={primaryCta}>
        I&apos;m done
        <Arrow />
      </button>
    );
  } else if (failed) {
    body = <Status lead={<Mic aria-hidden size={18} strokeWidth={2} className="text-sage-ink" />} title="Not sent yet" body="Your interview is safe. Send that answer again, or type it instead." />;
    action = (
      <button type="button" onClick={p.onResend} className={primaryCta}>
        Send again
        <Arrow />
      </button>
    );
  } else if (canRetryMic) {
    const copy = MIC_COPY[p.mic as "denied" | "no_device" | "lost"];
    body = <Status lead={<MicOff aria-hidden size={18} strokeWidth={2} className="text-sage-ink" />} title={copy.title} body={copy.body} />;
    action = (
      <button type="button" onClick={p.onListen} className={primaryCta}>
        Try again
      </button>
    );
  } else if (speaking) {
    body = <Status lead={<Volume2 aria-hidden size={18} strokeWidth={2} className="text-sage-ink" />} title="The interviewer is speaking" body="Answer out loud when the question ends. To answer sooner, just start talking." />;
  } else {
    body = <Status lead={<Mic aria-hidden size={18} strokeWidth={2} className="text-sage-ink" />} title="Your turn" body="Answer out loud when you're ready." />;
    action = (
      <button type="button" onClick={p.onListen} className={primaryCta}>
        Start answering
        <Arrow />
      </button>
    );
  }

  return (
    <div data-voice-dock data-turn={p.busy ? "sending" : p.turn} data-mic={p.mic}>
      <p className="sr-only" role="status" aria-live="polite">
        {p.announcement}
      </p>
      {hint ? (
        <div className="mb-3">
          <Notice>
            <span className="font-medium">{hint.title}</span> {hint.body}
          </Notice>
        </div>
      ) : null}

      <div className="flex min-h-[6.5rem] items-center rounded-lg border border-line bg-white px-5 py-4 shadow-sm lg:min-h-[8.5rem]">
        <div className="w-full">{body}</div>
      </div>

      <div className="mt-3 flex min-h-12 items-center justify-between gap-4">
        <button type="button" onClick={p.onTypeInstead} className={quietButton}>
          <Keyboard aria-hidden size={16} strokeWidth={2} />
          Type instead
        </button>
        {action ? <div className="ml-auto shrink-0">{action}</div> : null}
      </div>
    </div>
  );
}
