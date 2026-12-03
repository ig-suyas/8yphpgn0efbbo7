// Landing page body. Server component; the CTA is a slot (signed-in state streams in, or fixtures in
// the dev preview). Honest copy only: a demo, no customers, logos, testimonials, statistics or claims.
import { Ear, FileText, MessageSquareText } from "lucide-react";
import type { ReactNode } from "react";
import { Eyebrow, textLink } from "./chrome";
import { TRACK_COPY } from "./copy";
import { InView, Reveal, RevealWords } from "./motion";
import { StageDemo } from "./landing-client";
import { ReviewerIllustration } from "./reviewer-illustration";

const STEPS = [
  {
    icon: MessageSquareText,
    title: "Answer out loud or by typing",
    body: "Take the questions one at a time, in your own words. Your voice is turned into text for the reviewer and the audio is not saved; typing is always available.",
  },
  {
    icon: Ear,
    title: "The interviewer follows up on what you say",
    body: "Instead of a fixed script, it asks about the parts of your answer worth hearing more about, and moves on when you have covered them.",
  },
  {
    icon: FileText,
    title: "A reviewer sees a structured report",
    body: "Each question gets a short write-up against a rubric, with quotes from your own answers as evidence. A person reads it and decides.",
  },
];

const REVIEW_POINTS = [
  "A short write-up per question, with quotes from your answers as evidence.",
  "Strengths and gaps, measured against a written rubric for that question.",
  "Advisory scores that the reviewer can change, with the original kept.",
  "Your full answers, so nothing is read out of context.",
];

const FAIRNESS = [
  ["Accent, grammar and nervousness are not scored.", "The scorer reads for meaning. Spelling, phrasing and hesitation do not count against you."],
  ["Scores are advisory. A human reviews.", "Every report is read by a person on the review team, who can override any score."],
  ["The interviewer is an AI, and says so.", "It introduces itself as an AI interviewer in its first message. Nobody is pretending to be a person."],
];

const TRACK_ORDER = ["frontend", "backend", "fullstack", "behavioral", "resume", "devops"];

function Section({ id, n, label, title, children, intro }: { id: string; n: string; label: string; title: string; intro?: string; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="scroll-mt-20 border-t border-line">
      <div className="mx-auto w-full max-w-[1200px] px-6 py-20 lg:px-10 lg:py-28">
        <InView>
          <Eyebrow n={n}>{label}</Eyebrow>
          <h2 id={`${id}-title`} className="mt-6 max-w-[22ch] font-display text-3xl font-medium tracking-tight text-ink sm:text-[2.6rem] sm:leading-[1.1]">
            {title}
          </h2>
          {intro ? <p className="mt-5 max-w-[38rem] text-lg leading-relaxed text-ink-soft">{intro}</p> : null}
        </InView>
        {children}
      </div>
    </section>
  );
}

export function LandingView({ cta }: { cta: ReactNode }) {
  return (
    <>
      {/* Hero */}
      <section aria-labelledby="hero-title" className="mx-auto grid w-full max-w-[1200px] items-center gap-12 px-6 pb-20 pt-14 sm:pt-20 lg:min-h-[calc(100dvh-4rem)] lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] lg:gap-10 lg:px-10 lg:pb-24 lg:pt-12">
        <div>
          <Reveal id="hero-eyebrow">
            <p className="text-xs font-medium uppercase tracking-[0.16em] text-ink-soft">A private demo of an AI screening interview</p>
          </Reveal>
          <h1 id="hero-title" className="mt-6 font-display text-5xl font-medium tracking-[-0.025em] text-ink">
            <RevealWords id="hero-1" text="A calm first" className="block" />
            <RevealWords id="hero-2" text="interview that" className="block" delay={0.18} />
            <span className="block">
              <span className="relative inline-block italic">
                <RevealWords id="hero-3" text="listens." delay={0.32} />
                <svg aria-hidden viewBox="0 0 200 12" preserveAspectRatio="none" className="absolute -bottom-1 left-0 h-[0.14em] w-full text-coral">
                  <path d="M2 8c40-5 90-7 196-3" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
                </svg>
              </span>
            </span>
          </h1>
          <Reveal id="hero-copy" delay={0.5}>
            <p className="mt-8 max-w-[34rem] text-lg leading-relaxed text-ink-soft sm:text-xl sm:leading-relaxed">
              An AI interviewer asks one question at a time, follows up on what you actually said, and writes a structured report. A person reads it and decides.
            </p>
            <div className="mt-10 flex flex-wrap items-center gap-x-6 gap-y-4">
              {cta}
              <a href="#how" className={textLink}>
                How it works
              </a>
            </div>
            <ul className="mt-10 flex flex-wrap gap-x-6 gap-y-2 text-sm text-ink-soft">
              {["About 30 to 45 minutes", "Speak or type", "No camera"].map((t) => (
                <li key={t} className="flex items-center gap-2">
                  <span aria-hidden className="size-1.5 rounded-full bg-sage-ink/40" />
                  {t}
                </li>
              ))}
            </ul>
          </Reveal>
        </div>
        <Reveal id="hero-stage" delay={0.2} className="flex justify-center lg:justify-end">
          <StageDemo />
        </Reveal>
      </section>

      <Section id="how" n="01" label="How it works" title="Three steps, one conversation.">
        <ol className="mt-14 grid gap-12 md:grid-cols-3 md:gap-10">
          {STEPS.map((s, i) => (
            <InView as="li" key={s.title} delay={i * 0.08} className="border-t border-ink/80 pt-6">
              <div className="flex items-center justify-between">
                <span className="tnum font-display text-2xl text-coral-ink">{String(i + 1).padStart(2, "0")}</span>
                <s.icon aria-hidden size={22} strokeWidth={1.5} className="text-ink-soft" />
              </div>
              <h3 className="mt-8 font-display text-xl font-medium leading-snug text-ink">{s.title}</h3>
              <p className="mt-3 text-base leading-relaxed text-ink-soft">{s.body}</p>
            </InView>
          ))}
        </ol>
      </Section>

      <Section id="reviewer" n="02" label="What a reviewer sees" title="A structured report, not a verdict.">
        <div className="mt-14 grid items-center gap-14 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)] lg:gap-20">
          <ul className="divide-y divide-line border-y border-line">
            {REVIEW_POINTS.map((p, i) => (
              <InView as="li" key={p} delay={i * 0.06} className="flex gap-5 py-5">
                <span className="tnum pt-0.5 text-sm text-ink-soft">{String.fromCharCode(97 + i)}</span>
                <span className="text-base leading-relaxed text-ink sm:text-lg">{p}</span>
              </InView>
            ))}
          </ul>
          <InView>
            <ReviewerIllustration className="mx-auto w-full max-w-[34rem]" />
          </InView>
        </div>
      </Section>

      <Section
        id="fairness"
        n="03"
        label="Fairness"
        title="Fair by design, and honest about what it is."
        intro="An interview like this is only useful if it is fair to the person taking it. These are rules the system follows, not promises on a banner."
      >
        <dl className="mt-14 grid gap-10 md:grid-cols-3">
          {FAIRNESS.map(([t, d], i) => (
            <InView key={t} delay={i * 0.08} className="border-l border-line pl-6">
              <dt className="font-display text-xl font-medium leading-snug text-ink">{t}</dt>
              <dd className="mt-3 text-base leading-relaxed text-ink-soft">{d}</dd>
            </InView>
          ))}
        </dl>
      </Section>

      <Section id="tracks" n="04" label="Tracks" title="Six tracks, from intern to senior.">
        <ul className="mt-14 grid border-t border-line sm:grid-cols-2">
          {TRACK_ORDER.map((id, i) => (
            <InView
              as="li"
              key={id}
              delay={(i % 2) * 0.06}
              className={`flex items-baseline gap-5 border-b border-line py-6 ${i % 2 === 0 ? "sm:pr-10" : "sm:border-l sm:pl-10"}`}
            >
              <span className="tnum w-6 shrink-0 text-sm text-ink-soft">{String(i + 1).padStart(2, "0")}</span>
              <span>
                <span className="block font-display text-xl font-medium text-ink">{TRACK_COPY[id].title}</span>
                <span className="mt-1 block text-base leading-relaxed text-ink-soft">{TRACK_COPY[id].line}</span>
              </span>
            </InView>
          ))}
        </ul>
      </Section>

      <section aria-labelledby="begin-title" className="border-t border-line bg-ink text-paper">
        <div className="mx-auto flex w-full max-w-[1200px] flex-col items-start gap-10 px-6 py-20 lg:flex-row lg:items-end lg:justify-between lg:px-10 lg:py-28">
          <InView>
            <h2 id="begin-title" className="font-display text-4xl font-medium tracking-tight">
              Ready when you are.
            </h2>
            <p className="mt-5 max-w-[34rem] text-lg leading-relaxed text-paper/75">
              Set aside 30 to 45 minutes in one sitting. If the page reloads, you pick up where you were.
            </p>
          </InView>
          <InView delay={0.1} className="cta-on-ink">
            {cta}
          </InView>
        </div>
      </section>
    </>
  );
}
