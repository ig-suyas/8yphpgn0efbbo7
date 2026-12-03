"use client";
// "Check your sound": the step before the first question in voice mode (and after a reload, since a
// click is needed to turn sound back on). Explains why the mic is needed, asks for it, shows a live
// level, plays a test line (that click unlocks audio, also on iOS), and shows the voice model loading
// calmly. "Continue with basic voice" and "Type instead" are offered throughout. Presentational: the
// live room and the dev preview both feed it.
import { Check, Keyboard, Mic, Volume2 } from "lucide-react";
import { Arrow, focusRing, primaryCta, secondaryCta } from "@/components/candidate/chrome";
import type { ModelStatus } from "./browser/kokoro";
import { LevelMeter } from "./level-meter";
import type { LevelStore } from "./logic/level";
import { MIC_COPY, micUsable, type MicStatus } from "./logic/mic";
import type { SoundTest } from "./use-voice-room";

export interface SoundCheckViewProps {
  mic: MicStatus;
  micLevel?: LevelStore;
  /** Static level for previews. */
  micLevelValue?: number;
  soundTest: SoundTest;
  model: ModelStatus;
  basic?: boolean;
  /** A reload mid-interview: "Continue" instead of "Start". */
  resuming?: boolean;
  onAllowMic: () => void;
  onPlayTest: () => void;
  onStart: () => void;
  onBasic: () => void;
  onType: () => void;
}

export const quietButton = `inline-flex min-h-11 items-center gap-2 rounded-pill px-3 text-sm font-medium text-ink underline decoration-line decoration-2 underline-offset-[6px] transition-colors duration-150 ease-brand hover:decoration-ink ${focusRing}`;
const smallSecondary = `${secondaryCta} min-h-11 px-4 text-sm`;

function Row({ n, title, body, children }: { n: string; title: string; body: string; children: React.ReactNode }) {
  return (
    <li className="grid grid-cols-[2rem_minmax(0,1fr)] gap-x-3 py-5 sm:grid-cols-[2.5rem_minmax(0,1fr)_auto] sm:items-center sm:gap-x-6">
      <span className="tnum pt-0.5 text-xs font-medium tracking-[0.16em] text-coral-ink sm:pt-0">{n}</span>
      <div className="min-w-0">
        <p className="text-base font-medium text-ink">{title}</p>
        <p className="mt-1 text-sm leading-relaxed text-ink-soft">{body}</p>
      </div>
      <div className="col-start-2 mt-3 flex min-h-11 items-center sm:col-start-3 sm:mt-0 sm:justify-end">{children}</div>
    </li>
  );
}

function MicStep({ p }: { p: SoundCheckViewProps }) {
  if (p.mic === "idle") {
    return (
      <button type="button" onClick={p.onAllowMic} className={smallSecondary}>
        <Mic aria-hidden size={16} strokeWidth={2} />
        Allow microphone
      </button>
    );
  }
  if (p.mic === "requesting") return <p className="text-sm text-ink-soft">Waiting for your browser…</p>;
  if (micUsable(p.mic)) {
    return (
      <span className="flex items-center gap-3">
        <LevelMeter store={p.micLevel} value={p.micLevelValue} />
        <span className="text-sm text-ink-soft">{p.mic === "muted" ? "Seems muted" : "Say a few words"}</span>
      </span>
    );
  }
  return (
    <button type="button" onClick={p.onAllowMic} className={smallSecondary}>
      Try again
    </button>
  );
}

function SoundStep({ p }: { p: SoundCheckViewProps }) {
  if (p.soundTest === "playing") {
    return (
      <p className="flex items-center gap-2 text-sm text-ink-soft">
        <Volume2 aria-hidden size={16} strokeWidth={2} />
        Playing…
      </p>
    );
  }
  return (
    <button type="button" onClick={p.onPlayTest} className={smallSecondary}>
      {p.soundTest === "played" ? <Check aria-hidden size={16} strokeWidth={2} /> : <Volume2 aria-hidden size={16} strokeWidth={2} />}
      {p.soundTest === "played" ? "Play again" : "Play a test line"}
    </button>
  );
}

function ModelStep({ p }: { p: SoundCheckViewProps }) {
  if (p.basic) return <p className="text-sm text-ink-soft">Basic voice</p>;
  if (p.model.state === "ready") {
    return (
      <p className="flex items-center gap-2 text-sm text-ink">
        <Check aria-hidden size={16} strokeWidth={2} className="text-sage-ink" />
        Ready
      </p>
    );
  }
  if (p.model.state === "failed") return <p className="text-sm text-ink-soft">Basic voice instead</p>;
  const pct = Math.round(p.model.progress * 100);
  return (
    <div className="w-full sm:w-40">
      <div
        role="progressbar"
        aria-label="Preparing the interviewer's voice"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        className="h-1 overflow-hidden rounded-full bg-ink/10"
      >
        <div className="h-full rounded-full bg-sage-ink transition-[width] duration-300 ease-brand motion-reduce:transition-none" style={{ width: `${Math.max(4, pct)}%` }} />
      </div>
      <p className="tnum mt-2 text-xs text-ink-soft">{pct > 0 ? `Preparing · ${pct}%` : "Preparing…"}</p>
    </div>
  );
}

function modelBody(p: SoundCheckViewProps): string {
  if (p.basic) return "Lines that aren't prepared in advance use your browser's built-in voice.";
  if (p.model.state === "failed") return "The full voice couldn't load on this device, so your browser's built-in voice fills in.";
  if (p.model.state === "ready") return "Saved in your browser, so it loads instantly next time.";
  return "A one-time download, saved in your browser. You can start with a basic voice instead.";
}

export function SoundCheckView(p: SoundCheckViewProps) {
  const micOk = micUsable(p.mic);
  const trouble = p.mic === "denied" || p.mic === "no_device" || p.mic === "lost" ? MIC_COPY[p.mic] : null;
  const modelSettled = p.basic || p.model.state === "ready" || p.model.state === "failed";
  // "Start" may ask for the mic itself (the browser prompt appears on that click), so it is not
  // disabled just because the mic row was skipped. Only a blocked mic makes typing the main path.
  const micReady = micOk || p.mic === "idle";
  const canStart = micReady && modelSettled;
  const startLabel = p.resuming ? "Continue the interview" : "Start the interview";

  return (
    <>
      <div data-sound-check data-mic={p.mic} data-model={p.basic ? "basic" : p.model.state} className="min-h-0 flex-1 overflow-y-auto px-6 py-8 lg:flex-none lg:overflow-visible lg:p-0">
        <div className="lg:max-w-[40rem]">
          <p className="text-xs font-medium uppercase tracking-[0.16em] text-ink-soft">{p.resuming ? "Welcome back" : "Before we begin"}</p>
          <h1 className="mt-4 font-display text-[1.75rem] leading-tight tracking-[-0.01em] text-ink sm:text-[2rem]">Check your sound</h1>
          <p className="mt-4 max-w-[36rem] text-base leading-relaxed text-ink-soft sm:text-lg">
            The interviewer speaks each question, and you answer out loud. Your voice is turned into text for the reviewer; the audio itself is not saved.
          </p>

          {trouble ? (
            <div role="status" className="mt-6 rounded-md bg-sage px-4 py-3 text-sm leading-relaxed text-sage-ink">
              <p className="font-medium">{trouble.title}</p>
              <p className="mt-1">{trouble.body}</p>
            </div>
          ) : null}

          <ol className="mt-6 divide-y divide-line border-y border-line">
            <Row n="01" title="Microphone" body="Used only to hear your answers, never for anything else.">
              <MicStep p={p} />
            </Row>
            <Row n="02" title="Sound" body="Play a short line and set a comfortable volume.">
              <SoundStep p={p} />
            </Row>
            <Row n="03" title="The interviewer's voice" body={modelBody(p)}>
              <ModelStep p={p} />
            </Row>
          </ol>
        </div>
      </div>

      <div className="shrink-0 border-t border-line bg-paper px-6 pb-[max(env(safe-area-inset-bottom),0.75rem)] pt-3 lg:mt-10 lg:max-w-[40rem] lg:border-0 lg:bg-transparent lg:p-0">
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
          {trouble ? (
            <>
              <span className="hidden sm:block" />
              <button type="button" onClick={p.onType} className={primaryCta}>
                <Keyboard aria-hidden size={18} strokeWidth={2} />
                Type my answers instead
              </button>
            </>
          ) : (
            <>
              <button type="button" onClick={p.onType} className={`${quietButton} self-center sm:self-auto`}>
                <Keyboard aria-hidden size={16} strokeWidth={2} />
                Type instead
              </button>
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                {micReady && !modelSettled ? (
                  <button type="button" onClick={p.onBasic} className={secondaryCta}>
                    Continue with basic voice
                  </button>
                ) : null}
                <button type="button" onClick={p.onStart} disabled={!canStart || p.mic === "requesting"} className={primaryCta}>
                  {startLabel}
                  <Arrow />
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </>
  );
}
