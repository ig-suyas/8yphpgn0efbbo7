// Landing sections rendered on the server. Each driven section hands its parts to one <Scene>, whose
// single scroll-progress value moves them (transform and opacity only).
import type { ReactNode } from "react";
import { Badge, type BadgeTone } from "@/components/ui/badge";
import { Table, TBody, Td, Th, THead, Tr } from "@/components/ui/table";
import { CLOSING, FOOTER, HERO, PRIVACY, TEAM } from "./copy";
import { LandingOrb } from "./orb";
import { Scene } from "./scene";

const WRAP = "mx-auto w-full max-w-[1240px] px-5 sm:px-8";

/** A hero piece that waits for the glass intro, then rises in (order = --i). */
function Reveal({ i, children, className = "" }: { i: number; children: ReactNode; className?: string }) {
  return (
    <div data-reveal className={className} style={{ ["--i" as string]: i }}>
      {children}
    </div>
  );
}

export function Hero({ primary, secondary }: { primary: ReactNode; secondary: ReactNode }) {
  return (
    <Scene
      labelledBy="hero-title"
      offset="exit"
      className="relative"
      innerClassName={`${WRAP} flex min-h-[calc(100svh-4rem)] flex-col items-center justify-center py-10 text-center sm:py-12`}
      parts={[
        {
          rule: { range: [0, 1], y: [0, -48], scale: [1, 0.82], opacity: [1, 0.35] },
          node: (
            <Reveal i={0}>
              <LandingOrb state="idle" className="w-[clamp(8.5rem,min(18vw,26svh),14rem)]" />
            </Reveal>
          ),
        },
        {
          rule: { range: [0.1, 0.8], y: [0, -96], opacity: [1, 0] },
          className: "mt-8 flex flex-col items-center",
          node: (
            <>
              <Reveal i={1}>
                <h1 id="hero-title" className="max-w-[22ch] text-display font-semibold text-ink">
                  {HERO.title}
                </h1>
              </Reveal>
              <Reveal i={2}>
                <p className="mt-6 max-w-[38rem] text-lead text-ink-soft sm:mt-7">{HERO.body}</p>
              </Reveal>
              <Reveal i={3} className="mt-8 flex flex-col items-stretch gap-3 max-sm:w-full sm:mt-9 sm:flex-row sm:items-center">
                {primary}
                {secondary}
              </Reveal>
            </>
          ),
        },
      ]}
    />
  );
}

/* ---------- What your team sees: two real UI renders (sample data) ---------- */

function ReportRender() {
  const rows = [
    { q: "Design a retry policy for a payment webhook.", score: 4.0, quote: "We moved retries to a dead-letter queue after the second outage, so one bad message stopped blocking the rest." },
    { q: "Tell me about an incident you owned.", score: 3.2, quote: "I wrote the timeline that night and we added an alert on queue age the next week." },
  ];
  return (
    <div className="rounded-lg border border-line bg-paper-raised p-5 sm:p-7">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-line pb-5">
        <div>
          <p className="text-h3 font-semibold text-ink">Sample applicant</p>
          <p className="mt-1 text-small text-ink-soft">Backend, mid level · 34 minutes</p>
        </div>
        <div className="text-right">
          <p className="tnum text-[2.5rem] font-semibold leading-none tracking-tight text-ink">3.6</p>
          <p className="mt-1 text-caption text-ink-soft">Advisory score out of 5</p>
        </div>
      </div>
      <ul className="divide-y divide-line">
        {rows.map((r) => (
          <li key={r.q} className="py-5 last:pb-0">
            <div className="flex items-baseline justify-between gap-4">
              <p className="text-body font-semibold text-ink">{r.q}</p>
              <span className="tnum shrink-0 text-body font-semibold text-ink">{r.score.toFixed(1)}</span>
            </div>
            <div className="mt-3 h-1.5 rounded-full bg-mist">
              <div className="h-full rounded-full bg-ink" style={{ width: `${(r.score / 5) * 100}%` }} />
            </div>
            <blockquote className="mt-4 border-l-2 border-accent bg-accent-wash/60 px-4 py-3 text-small text-ink">&ldquo;{r.quote}&rdquo;</blockquote>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ListRender() {
  const rows: { name: string; track: string; status: string; tone: BadgeTone; score: string }[] = [
    { name: "Aanya R.", track: "Backend", status: "Completed", tone: "ok", score: "3.6" },
    { name: "Marco L.", track: "Frontend", status: "In progress", tone: "progress", score: "–" },
    { name: "Jonas K.", track: "Full stack", status: "Completed", tone: "ok", score: "4.1" },
    { name: "Wen T.", track: "DevOps", status: "Left early", tone: "neutral", score: "–" },
  ];
  return (
    <div className="overflow-hidden rounded-lg border border-line bg-paper-raised">
      <div className="flex items-center justify-between gap-4 border-b border-line px-4 py-3.5">
        <p className="text-small font-semibold text-ink">Applicants · Backend role</p>
        <Badge tone="accent" dot={false}>
          Sample data
        </Badge>
      </div>
      <Table>
        <THead>
          <tr>
            <Th>Applicant</Th>
            <Th className="max-sm:hidden">Track</Th>
            <Th className="max-sm:hidden">Status</Th>
            <Th numeric>Score</Th>
          </tr>
        </THead>
        <TBody>
          {rows.map((r) => (
            <Tr key={r.name}>
              <Td>
                <span className="font-semibold">{r.name}</span>
                {/* Phones: two columns; track and status move under the name. */}
                <span className="mt-1.5 flex flex-wrap items-center gap-2 sm:hidden">
                  <span className="text-ink-soft">{r.track}</span>
                  <Badge tone={r.tone}>{r.status}</Badge>
                </span>
              </Td>
              <Td className="text-ink-soft max-sm:hidden">{r.track}</Td>
              <Td className="max-sm:hidden">
                <Badge tone={r.tone}>{r.status}</Badge>
              </Td>
              <Td numeric className="font-semibold">
                {r.score}
              </Td>
            </Tr>
          ))}
        </TBody>
      </Table>
    </div>
  );
}

function Figure({ caption, children }: { caption: string; children: ReactNode }) {
  return (
    <figure>
      <div aria-hidden>{children}</div>
      <figcaption className="mt-4 text-small text-ink-soft">{caption}</figcaption>
    </figure>
  );
}

export function TeamSees() {
  return (
    <Scene
      id="team"
      labelledBy="team-title"
      offset="through"
      className="scroll-mt-16 bg-tint-4 py-24 sm:py-32"
      innerClassName={`${WRAP} grid gap-12 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] lg:gap-x-16 lg:gap-y-14`}
      parts={[
        {
          rule: { range: [0, 0.3], y: [48, 0], opacity: [0, 1] },
          className: "lg:col-span-2",
          node: (
            <div className="max-w-[44rem]">
              <h2 id="team-title" className="text-h2 font-semibold text-ink">
                {TEAM.title}
              </h2>
              <p className="mt-5 text-lead text-ink-soft">{TEAM.body}</p>
            </div>
          ),
        },
        {
          rule: { range: [0.05, 0.9], y: [96, -24], opacity: [0, 1] },
          node: (
            <Figure caption={TEAM.reportCaption}>
              <ReportRender />
            </Figure>
          ),
        },
        {
          rule: { range: [0.1, 0.95], y: [180, -40], opacity: [0, 1] },
          className: "lg:pt-24",
          node: (
            <Figure caption={TEAM.listCaption}>
              <ListRender />
            </Figure>
          ),
        },
      ]}
    />
  );
}

export function PrivacyFairness() {
  return (
    <Scene
      id="privacy"
      labelledBy="privacy-title"
      offset="enter"
      className="scroll-mt-16 border-t border-line py-24 sm:py-32"
      innerClassName={`${WRAP} grid gap-10 md:grid-cols-2 md:gap-x-16`}
      parts={[
        {
          rule: { range: [0, 0.6], y: [40, 0], opacity: [0, 1] },
          className: "md:col-span-2",
          node: (
            <h2 id="privacy-title" className="text-h2 font-semibold text-ink">
              {PRIVACY.title}
            </h2>
          ),
        },
        ...PRIVACY.blocks.map((b, i) => ({
          rule: { range: [0.1 + i * 0.12, 0.75 + i * 0.12] as [number, number], y: [56, 0] as [number, number], opacity: [0, 1] as [number, number] },
          className: "border-t-2 border-ink pt-6",
          node: (
            <>
              <h3 className="text-h3 font-semibold text-ink">{b.title}</h3>
              <p className="mt-3 max-w-[30rem] text-body text-ink-soft">{b.body}</p>
            </>
          ),
        })),
      ]}
    />
  );
}

export function Closing({ cta }: { cta: ReactNode }) {
  return (
    <Scene
      labelledBy="closing-title"
      offset="enter"
      className="bg-ink text-paper [--focus:var(--paper)]"
      innerClassName={`${WRAP} flex flex-col items-start gap-10 py-24 sm:py-32 lg:flex-row lg:items-end lg:justify-between`}
      parts={[
        {
          rule: { range: [0, 0.7], y: [48, 0], opacity: [0, 1] },
          node: (
            <div className="max-w-[40rem]">
              <h2 id="closing-title" className="text-h2 font-semibold">
                {CLOSING.title}
              </h2>
              <p className="mt-5 text-lead text-paper/75">{CLOSING.body}</p>
            </div>
          ),
        },
        { rule: { range: [0.15, 0.8], y: [32, 0], opacity: [0, 1] }, className: "max-sm:w-full [&>*]:max-sm:w-full", node: cta },
      ]}
    />
  );
}

export function LandingFooter() {
  return (
    <footer className="border-t border-line bg-paper">
      <div className={`${WRAP} grid gap-10 py-14 md:grid-cols-[minmax(0,1fr)_auto] md:gap-16`}>
        <div className="max-w-[24rem]">
          <p className="text-[1.3125rem] font-semibold tracking-[-0.03em] text-ink">Workforce</p>
          <p className="mt-3 text-small text-ink-soft">{FOOTER.note}</p>
        </div>
        <div className="grid grid-cols-2 gap-10 sm:gap-16">
          {FOOTER.groups.map((g) => (
            <nav key={g.title} aria-label={g.title}>
              <p className="text-caption font-semibold text-ink-soft">{g.title}</p>
              <ul className="mt-3 flex flex-col">
                {g.links.map((l) => (
                  <li key={l.label}>
                    <a href={l.href} className="inline-flex min-h-11 items-center rounded-sm text-small text-ink underline-offset-4 hover:underline focus-ring">
                      {l.label}
                    </a>
                  </li>
                ))}
              </ul>
            </nav>
          ))}
        </div>
      </div>
    </footer>
  );
}
