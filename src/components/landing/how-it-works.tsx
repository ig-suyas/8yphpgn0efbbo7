"use client";
// "How it works": four pinned chapters on one sticky stage. ONE driver value (the section's scroll
// progress, 0..1, native scroll) computes everything: which chapter is showing, the colour of the
// stage, the progress ticks, where the orb sits and every element inside the chapter pictures.
// Chapter i owns progress [i/4, (i+1)/4]: the next chapter rises in from below while the current one
// rises away (scrolling down means "forward"). The orb never leaves; it moves and changes state.
// Transform and opacity only. Reduced motion and no-JS get the static layout (static-css.ts).
import { useMotionValueEvent, useScroll, useTransform, type MotionValue } from "motion/react";
import * as m from "motion/react-m";
import { useRef, useState } from "react";
import { HOW } from "./copy";
import { LandingOrb, type OrbState } from "./orb";

const N = HOW.chapters.length;
const EDGE = 0.04;
const ORB_STATE: OrbState[] = ["thinking", "speaking", "thinking", "idle"];

/** Shared stage grid: the chapter layers and the persistent layer line up cell for cell. */
const GRID =
  "mx-auto grid h-full w-full max-w-[1240px] grid-rows-[auto_minmax(0,1fr)] content-start gap-6 px-5 pt-20 sm:px-8 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:grid-rows-[auto] lg:content-center lg:gap-12 lg:pt-0";

/** The picture cell: under the text on wide screens' grid; pinned to the stage bottom on phones. */
const VIS = "flex justify-center max-lg:absolute max-lg:inset-x-5 max-lg:bottom-6 lg:items-center";

/** The picture box is sized in em so every picture scales as one piece (font-size set per breakpoint). */
const BOX = "wf-box relative mx-auto h-[22em] w-[24em] max-w-full";

function windowFor(i: number) {
  const s = i / N;
  const e = (i + 1) / N;
  const input: number[] = [];
  const opacity: number[] = [];
  const shift: number[] = [];
  if (i === 0) {
    input.push(0);
    opacity.push(1);
    shift.push(0);
  } else {
    input.push(s - EDGE, s + EDGE);
    opacity.push(0, 1);
    shift.push(1, 0);
  }
  if (i === N - 1) {
    input.push(1);
    opacity.push(1);
    shift.push(0);
  } else {
    input.push(e - EDGE, e + EDGE);
    opacity.push(1, 0);
    shift.push(0, -1);
  }
  return { input, opacity, shift };
}

function useChapter(p: MotionValue<number>, i: number, distance: number) {
  const w = windowFor(i);
  const opacity = useTransform(p, w.input, w.opacity);
  const y = useTransform(p, w.input, w.shift.map((v) => v * distance));
  return { opacity, y };
}

const em = (v: number) => `${v}em`;

function Tick({ p, i }: { p: MotionValue<number>; i: number }) {
  const scaleX = useTransform(p, [i / N, (i + 1) / N], [0, 1]);
  return (
    <span className="relative h-0.5 flex-1 overflow-hidden rounded-full bg-ink/12">
      <m.span data-drive className="absolute inset-0 origin-left bg-ink" style={{ scaleX }} />
    </span>
  );
}

function Tint({ p, k }: { p: MotionValue<number>; k: number }) {
  const opacity = useTransform(p, [k / N - EDGE, k / N + EDGE], [0, 1]);
  const bg = ["", "bg-tint-2", "bg-tint-3", "bg-tint-4"][k];
  return <m.div aria-hidden data-tint className={`absolute inset-0 ${bg}`} style={{ opacity }} />;
}

/* ---------- Chapter pictures (illustrations: aria-hidden; the text beside them says it all) ---------- */

function ResumePicture({ p }: { p: MotionValue<number> }) {
  // The resume slides toward the orb, then is taken in as the conversation begins.
  const x = useTransform(p, [0, 0.2, 0.25 + EDGE], [0, 1.6, 7.5], { clamp: true });
  const scale = useTransform(p, [0.2, 0.25 + EDGE], [1, 0.25]);
  const opacity = useTransform(p, [0.21, 0.25 + EDGE], [1, 0]);
  const xEm = useTransform(x, em);
  return (
    <m.div data-drive className="absolute left-[0.5em] top-[3.5em] w-[10.5em]" style={{ x: xEm, scale, opacity }}>
      <div className="rounded-[0.6em] border border-line bg-paper-raised p-[1em] shadow-sm">
        <p className="text-[0.95em] font-semibold leading-tight text-ink">Sample applicant</p>
        <p className="mt-[0.2em] text-[0.85em] leading-tight text-ink-soft">Backend engineer</p>
        <div className="mt-[1em] space-y-[0.45em]">
          {[100, 86, 92, 64].map((w, i) => (
            <span key={i} className="block h-[0.4em] rounded-full bg-mist" style={{ width: `${w}%` }} />
          ))}
        </div>
        <p className="mt-[1em] text-[0.85em] font-semibold leading-tight text-ink">Payments team, 4 years</p>
        <div className="mt-[0.6em] space-y-[0.45em]">
          {[94, 78].map((w, i) => (
            <span key={i} className="block h-[0.4em] rounded-full bg-mist" style={{ width: `${w}%` }} />
          ))}
        </div>
      </div>
    </m.div>
  );
}

function Bubble({ children, side = "left", className = "", top }: { children: React.ReactNode; side?: "left" | "right"; className?: string; top?: string }) {
  return (
    <div
      style={top ? { top } : undefined}
      className={`absolute rounded-[0.8em] px-[1em] py-[0.75em] text-[0.9em] leading-snug ${
        side === "left" ? "rounded-tl-[0.2em] border border-line bg-paper-raised text-ink" : "rounded-tr-[0.2em] bg-ink text-paper"
      } ${className}`}
    >
      {children}
    </div>
  );
}

/** The applicant's spoken answer: a waveform, never words (the applicant never sees a transcript). */
function Voice({ top, length, bars }: { top: string; length: string; bars: number[] }) {
  return (
    <Bubble side="right" top={top} className="right-[0.5em] flex w-[12em] items-center gap-[0.6em]">
      <span className="flex h-[1.6em] flex-1 items-center gap-[0.22em]">
        {bars.map((h, i) => (
          <span key={i} className="w-[0.28em] rounded-full bg-paper/80" style={{ height: `${h * 100}%` }} />
        ))}
      </span>
      <span className="text-[0.95em] text-paper/80">{length}</span>
    </Bubble>
  );
}

function ConversationPicture({ p }: { p: MotionValue<number> }) {
  const answerOpacity = useTransform(p, [0.3, 0.35], [0, 1]);
  const answerY = useTransform(p, [0.3, 0.35], [12, 0]);
  const followOpacity = useTransform(p, [0.38, 0.43], [0, 1]);
  const followY = useTransform(p, [0.38, 0.43], [12, 0]);
  const replyOpacity = useTransform(p, [0.44, 0.48], [0, 1]);
  const replyY = useTransform(p, [0.44, 0.48], [12, 0]);
  return (
    <>
      <Bubble className="left-[7.4em] top-[1em] w-[16em]">Tell me about the queue you built on the payments team. What broke first?</Bubble>
      <m.div data-drive style={{ opacity: answerOpacity, y: answerY }}>
        <Voice top="6.6em" length="0:42" bars={[0.4, 0.8, 0.55, 1, 0.7, 0.35, 0.9, 0.6, 0.45, 0.75, 0.5, 0.3]} />
      </m.div>
      <m.div data-drive style={{ opacity: followOpacity, y: followY }}>
        <Bubble className="left-[7.4em] top-[10.6em] w-[15.5em]">You mentioned the second outage. What did you change after it?</Bubble>
      </m.div>
      <m.div data-drive style={{ opacity: replyOpacity, y: replyY }}>
        <Voice top="16.2em" length="0:27" bars={[0.5, 0.9, 0.4, 0.7, 1, 0.55, 0.8, 0.35, 0.6, 0.45]} />
      </m.div>
    </>
  );
}

function ScoreRow({ p, label, score, at }: { p: MotionValue<number>; label: string; score: number; at: number }) {
  const scaleX = useTransform(p, [at, at + 0.08], [0.05, 1]);
  return (
    <div className="space-y-[0.45em]">
      <div className="flex items-baseline justify-between gap-[1em] text-[0.85em]">
        <span className="text-ink">{label}</span>
        <span className="tnum font-semibold text-ink">{score.toFixed(1)}</span>
      </div>
      <div className="h-[0.4em] rounded-full bg-mist">
        <m.div data-drive className="h-full origin-left rounded-full bg-ink" style={{ width: `${(score / 5) * 100}%`, scaleX }} />
      </div>
    </div>
  );
}

function ReportPicture({ p }: { p: MotionValue<number> }) {
  return (
    <div className="absolute left-[4.5em] top-[1.6em] w-[19em] rounded-[0.8em] border border-line bg-paper-raised p-[1.25em] shadow-sm">
      <div className="flex items-start justify-between gap-[1em]">
        <div>
          <p className="text-[0.95em] font-semibold leading-tight text-ink">Sample applicant</p>
          <p className="mt-[0.2em] text-[0.85em] text-ink-soft">Backend, mid level</p>
        </div>
        <p className="text-right leading-none">
          <span className="tnum block text-[2em] font-semibold tracking-tight text-ink">3.6</span>
          <span className="block pt-[0.3em] text-[0.85em] text-ink-soft">advisory</span>
        </p>
      </div>
      <div className="mt-[1.2em] space-y-[0.9em]">
        <ScoreRow p={p} label="Designing for failure" score={4} at={0.52} />
        <ScoreRow p={p} label="Owning an incident" score={3.2} at={0.56} />
      </div>
      <p className="mt-[1.1em] rounded-[0.4em] bg-accent-wash px-[0.7em] py-[0.55em] text-[0.85em] leading-snug text-ink">
        &ldquo;We moved retries to a dead-letter queue after the second outage.&rdquo;
      </p>
    </div>
  );
}

function DecisionPicture({ p }: { p: MotionValue<number> }) {
  const chosen = useTransform(p, [0.86, 0.9], [0, 1]);
  return (
    <div className="absolute left-[4.5em] top-[3.2em] w-[19em] rounded-[0.8em] border border-line bg-paper-raised p-[1.25em] shadow-sm">
      <div className="flex items-center justify-between gap-[1em]">
        <div>
          <p className="text-[0.95em] font-semibold leading-tight text-ink">Sample applicant</p>
          <p className="mt-[0.2em] text-[0.85em] text-ink-soft">Reviewed by Sam, hiring lead</p>
        </div>
        <span className="tnum text-[1.5em] font-semibold text-ink">3.8</span>
      </div>
      <p className="mt-[0.9em] border-t border-line pt-[0.8em] text-[0.85em] leading-snug text-ink-soft">Score changed from 3.6 after reading the full answer. The original is kept.</p>
      <div className="mt-[1.1em] flex gap-[0.6em]">
        <span className="relative inline-flex h-[2.6em] flex-1 items-center justify-center gap-[0.4em] rounded-[0.5em] bg-ink text-[0.9em] font-semibold text-paper">
          Move forward
          <m.svg data-drive viewBox="0 0 16 16" className="size-[1em] text-accent" style={{ opacity: chosen }}>
            <path d="m3 8.5 3 3 7-7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </m.svg>
        </span>
        <span className="inline-flex h-[2.6em] flex-1 items-center justify-center rounded-[0.5em] border border-line-strong text-[0.9em] font-semibold text-ink">Not now</span>
      </div>
    </div>
  );
}

const PICTURES = [ResumePicture, ConversationPicture, ReportPicture, DecisionPicture];

function Chapter({ p, i }: { p: MotionValue<number>; i: number }) {
  const c = HOW.chapters[i];
  const text = useChapter(p, i, 56);
  const pic = useChapter(p, i, 36);
  const Picture = PICTURES[i];
  return (
    <article data-chapter aria-labelledby={`chapter-${c.id}`} className="absolute inset-0">
      <div className={GRID}>
        <m.div data-drive className="flex flex-col justify-center" style={text}>
          <p className="tnum text-small font-semibold text-accent-ink">
            {String(i + 1).padStart(2, "0")} <span className="text-ink-soft">/ {String(N).padStart(2, "0")}</span>
          </p>
          <h3 id={`chapter-${c.id}`} className="mt-3 text-h2 font-semibold text-ink">
            {c.label}
          </h3>
          <p className="mt-4 max-w-[34rem] text-lead text-ink-soft">{c.body}</p>
        </m.div>
        <m.div data-drive data-vis aria-hidden className={VIS} style={pic}>
          <div className={BOX}>
            <Picture p={p} />
          </div>
        </m.div>
      </div>
    </article>
  );
}

export function HowItWorks() {
  const ref = useRef<HTMLElement>(null);
  const { scrollYProgress: p } = useScroll({ target: ref, offset: ["start start", "end end"] });
  const [chapter, setChapter] = useState(0);
  useMotionValueEvent(p, "change", (v) => {
    const next = Math.min(N - 1, Math.max(0, Math.floor(v * N)));
    setChapter((c) => (c === next ? c : next));
  });

  // The orb's place per chapter (em, from the picture box's centre) and its size.
  const stops = [0, 0.25 - EDGE, 0.25 + EDGE, 0.5 - EDGE, 0.5 + EDGE, 0.75 - EDGE, 0.75 + EDGE, 1];
  const ox = useTransform(p, stops, [6.2, 6.2, -7.6, -7.6, -9.6, -9.6, -9.8, -9.8]);
  const oy = useTransform(p, stops, [0, 0, -6.6, -6.6, -8.3, -8.3, -8.8, -8.8]);
  const os = useTransform(p, stops, [1, 1, 0.62, 0.62, 0.4, 0.4, 0.36, 0.36]);
  const oxEm = useTransform(ox, em);
  const oyEm = useTransform(oy, em);

  return (
    <section ref={ref} id="how" aria-labelledby="how-title" data-pin-root className="relative h-[400svh] scroll-mt-16 lg:h-[460svh]">
      <div data-pin-stage className="sticky top-16 h-[calc(100svh-4rem)] overflow-hidden bg-tint-1">
        {[1, 2, 3].map((k) => (
          <Tint key={k} p={p} k={k} />
        ))}

        {/* Persistent layer: the section title, the progress ticks and the orb. */}
        <div data-pin-persist className="absolute inset-0">
          <div className="mx-auto w-full max-w-[1240px] px-5 pt-6 sm:px-8 lg:pt-12">
            <h2 id="how-title" className="text-small font-semibold text-ink">
              {HOW.title}
            </h2>
            <div data-pin-only aria-hidden className="mt-3 flex max-w-[16rem] gap-1.5">
              {HOW.chapters.map((c, i) => (
                <Tick key={c.id} p={p} i={i} />
              ))}
            </div>
          </div>
          <div data-pin-only aria-hidden className="absolute inset-0">
            <div className={GRID}>
              <div />
              <div className={VIS}>
                <div className={BOX}>
                  <m.div data-drive className="absolute left-1/2 top-1/2 -ml-[4em] -mt-[4em] w-[8em]" style={{ x: oxEm, y: oyEm, scale: os }}>
                    <LandingOrb state={ORB_STATE[chapter]} />
                  </m.div>
                </div>
              </div>
            </div>
          </div>
        </div>

        {HOW.chapters.map((c, i) => (
          <Chapter key={c.id} p={p} i={i} />
        ))}
      </div>
    </section>
  );
}
