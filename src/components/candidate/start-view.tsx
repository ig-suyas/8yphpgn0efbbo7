"use client";
// Presentational /start form: track cards, level segmented control, optional resume text, and the
// "What to expect" block. The live container (src/app/start/start-form.tsx) owns the API calls.
import Link from "next/link";
import type { FormEvent } from "react";
import { Arrow, focusRing, Notice, primaryCta } from "./chrome";
import { FAIRNESS_LINE, LEVELS, trackLine, trackTitle, type LevelId, type TrackOption } from "./copy";

export type { LevelId, TrackOption };

export interface StartViewProps {
  tracks: TrackOption[];
  trackId: string;
  level: LevelId;
  resumeText: string;
  busy: boolean;
  problem: { title: string; detail?: string } | null;
  /** An interview is already in progress: offer to resume instead of the form. */
  active: boolean;
  onTrack: (id: string) => void;
  onLevel: (id: LevelId) => void;
  onResume: (text: string) => void;
  onSubmit: (e: FormEvent) => void;
}

function StepHeading({ n, children, id }: { n: string; children: string; id: string }) {
  return (
    <legend id={id} className="flex w-full items-center gap-4 font-display text-2xl font-medium text-ink">
      <span className="tnum font-sans text-xs font-medium tracking-[0.16em] text-coral-ink">{n}</span>
      {children}
    </legend>
  );
}

function Expect() {
  const items = [
    ["About 30 to 45 minutes", "A conversation of about eight questions, one at a time."],
    ["One continuous session", "It cannot be paused, so start when you have the time."],
    ["A refresh resumes", "If the page reloads, you pick up where you were, draft included."],
    ["Speak or type", "Your voice is turned into text for the reviewer; the audio is not saved. Typing is always available."],
    ["Your own words", "Accent, grammar and nervousness are not scored. A person reviews every report."],
  ];
  return (
    <aside aria-labelledby="expect-title" className="lg:sticky lg:top-24">
      <h2 id="expect-title" className="font-display text-xl font-medium text-ink">
        What to expect
      </h2>
      <dl className="mt-5 divide-y divide-line border-y border-line">
        {items.map(([t, d]) => (
          <div key={t} className="py-4">
            <dt className="text-base font-medium text-ink">{t}</dt>
            <dd className="mt-1 text-sm leading-relaxed text-ink-soft">{d}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-5 rounded-md bg-sage px-4 py-3 text-sm leading-relaxed text-sage-ink">
        This is a demo. {FAIRNESS_LINE}
      </p>
    </aside>
  );
}

export function StartView(p: StartViewProps) {
  const resumeNeeded = p.trackId === "resume";
  return (
    <div className="mx-auto grid w-full max-w-[1200px] gap-x-20 gap-y-12 px-6 pb-24 pt-12 lg:grid-cols-[minmax(0,1fr)_20rem] lg:grid-rows-[auto_1fr] lg:px-10 lg:pt-16 xl:grid-cols-[minmax(0,1fr)_22rem]">
      <div className="min-w-0 lg:col-start-1 lg:row-start-1">
        <p className="text-xs font-medium uppercase tracking-[0.16em] text-ink-soft">Before you begin</p>
        <h1 className="mt-4 font-display text-4xl font-medium tracking-tight text-ink">Choose your interview</h1>
        <p className="mt-4 max-w-[36rem] text-lg leading-relaxed text-ink-soft">
          Pick the track and level that fit you. The interviewer, an AI, asks one question at a time and follows up on what you say.
        </p>
      </div>

      <div className="lg:col-start-2 lg:row-span-2 lg:row-start-1">
        <Expect />
      </div>

      <div className="min-w-0 lg:col-start-1 lg:row-start-2">
        {p.active ? (
          <div className="border-t border-line pt-10">
            <p className="font-display text-2xl text-ink">You have an interview in progress.</p>
            <p className="mt-2 text-base text-ink-soft">It picks up at the question you were on.</p>
            <Link href="/interview" className={`${primaryCta} mt-8`}>
              Resume interview
              <Arrow />
            </Link>
          </div>
        ) : (
          <form onSubmit={p.onSubmit} className="space-y-14">
            <fieldset>
              <StepHeading n="01" id="track-title">
                Track
              </StepHeading>
              <div className="mt-5 grid gap-3 sm:grid-cols-2">
                {p.tracks.map((t) => {
                  const on = p.trackId === t.id;
                  return (
                    <label
                      key={t.id}
                      className={`group relative flex min-h-11 cursor-pointer gap-4 rounded-lg border bg-white/50 p-4 transition-colors duration-150 ease-brand has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ink sm:p-5 ${
                        on ? "border-ink bg-white" : "border-line hover:border-ink/30 hover:bg-white"
                      }`}
                    >
                      <input
                        type="radio"
                        name="track"
                        value={t.id}
                        checked={on}
                        onChange={() => p.onTrack(t.id)}
                        className="peer sr-only"
                      />
                      <span
                        aria-hidden
                        className={`mt-1 flex size-4 shrink-0 items-center justify-center rounded-full border transition-colors duration-150 ease-brand ${on ? "border-ink" : "border-stone"}`}
                      >
                        <span className={`size-2 rounded-full bg-coral transition-transform duration-200 ease-brand ${on ? "scale-100" : "scale-0"}`} />
                      </span>
                      <span className="min-w-0">
                        <span className="block text-base font-medium text-ink">{trackTitle(t)}</span>
                        <span className="mt-1 block text-sm leading-relaxed text-ink-soft">{trackLine(t)}</span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </fieldset>

            <fieldset>
              <StepHeading n="02" id="level-title">
                Level
              </StepHeading>
              <div role="radiogroup" aria-labelledby="level-title" className="mt-5 inline-grid w-full grid-cols-2 gap-1 rounded-lg border border-line bg-white/50 p-1 sm:w-auto sm:grid-cols-4">
                {LEVELS.map((l) => {
                  const on = p.level === l.id;
                  return (
                    <label
                      key={l.id}
                      className={`flex min-h-11 cursor-pointer items-center justify-center rounded-md px-5 text-base transition-colors duration-150 ease-brand has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-1 has-[:focus-visible]:outline-ink ${
                        on ? "bg-ink font-medium text-paper" : "text-ink-soft hover:bg-white hover:text-ink"
                      }`}
                    >
                      <input type="radio" name="level" value={l.id} checked={on} onChange={() => p.onLevel(l.id)} className="sr-only" />
                      {l.label}
                    </label>
                  );
                })}
              </div>
            </fieldset>

            <fieldset>
              <StepHeading n="03" id="resume-title">
                {resumeNeeded ? "Resume text" : "Resume text (optional)"}
              </StepHeading>
              <p id="resume-hint" className="mt-2 max-w-[36rem] text-sm leading-relaxed text-ink-soft">
                {resumeNeeded ? "Needed for this track. " : "Extra context for the interviewer. "}
                Plain text only. Only the points the interviewer needs are kept, not the full text. This is a demo, so please use made-up details.
              </p>
              <label htmlFor="resume" className="sr-only">
                Resume text
              </label>
              <textarea
                id="resume"
                value={p.resumeText}
                onChange={(e) => p.onResume(e.target.value)}
                rows={7}
                maxLength={12000}
                required={resumeNeeded}
                aria-describedby="resume-hint"
                placeholder={resumeNeeded ? "Paste your resume text" : "Paste your resume text, or leave this empty"}
                className={`mt-4 block w-full resize-y rounded-lg border border-line bg-white px-4 py-3 text-base leading-relaxed text-ink placeholder:text-ink-soft transition-colors duration-150 ease-brand hover:border-ink/25 focus:border-ink/40 ${focusRing}`}
              />
            </fieldset>

            <div className="space-y-4 border-t border-line pt-10">
              {p.problem ? (
                <Notice>
                  {p.problem.title}
                  {p.problem.detail ? ` ${p.problem.detail}` : ""}
                </Notice>
              ) : null}
              <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
                <button type="submit" disabled={p.busy || !p.trackId} className={primaryCta}>
                  {p.busy ? "Starting…" : "Start interview"}
                  <Arrow />
                </button>
                {p.busy && p.resumeText.trim() ? <span className="text-sm text-ink-soft">Reading your resume…</span> : null}
              </div>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
