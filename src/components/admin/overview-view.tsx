// Overview page body. Presentational: takes OverviewData and link bases, no data access.
import Link from "next/link";
import { formatCount, formatPercent, initials, LEVEL_LABELS, RANGE_LABELS, timeAgo } from "@/lib/admin/format";
import { hrefWith } from "@/lib/admin/links";
import type { InterviewSummary, OverviewData, RangeKey } from "@/lib/admin/types";
import { FunnelChart, OutcomeBar, TrendChart } from "./charts";
import { Reveal } from "./motion";
import { ArrowShift, Eyebrow, focusRing, InitialsAvatar, primaryButton, SampleChip, SectionHeading, StatusBadge } from "./primitives";
import { EmptyInterviews } from "./states";

const RANGES: RangeKey[] = ["7d", "30d", "all"];

function summaryLine(d: OverviewData): string {
  const span = d.range === "all" ? "so far" : `in the last ${RANGE_LABELS[d.range]}`;
  if (d.funnel.started === 0) return `No interviews started ${span}.`;
  const rate = formatPercent((d.funnel.completed / d.funnel.started) * 100, 0);
  return `${formatCount(d.funnel.completed)} of ${formatCount(d.funnel.started)} interviews started ${span} were completed (${rate}).`;
}

export function OverviewView({
  data,
  basePath = "/admin",
  candidatesHref = "/admin/candidates",
  detailBase = "/admin/candidates/",
}: {
  data: OverviewData;
  basePath?: string;
  candidatesHref?: string;
  detailBase?: string;
}) {
  const now = new Date(data.asOf);
  const sampleParam = data.includeSample ? null : "hide";
  return (
    <div className="space-y-16">
      <Reveal id="overview-hero" className="space-y-6">
        <div className="space-y-3">
          <Eyebrow>Overview</Eyebrow>
          <h1 className="font-display text-3xl font-medium tracking-tight text-ink sm:text-4xl">Interviews at a glance</h1>
          <p className="max-w-2xl text-base text-ink-soft">{summaryLine(data)}</p>
        </div>
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          <nav aria-label="Date range" className="inline-flex rounded-pill border border-line bg-white/60 p-1">
            {RANGES.map((r) => {
              const active = r === data.range;
              return (
                <Link
                  key={r}
                  href={hrefWith(basePath, { range: r === "30d" ? null : r, sample: sampleParam })}
                  aria-current={active ? "page" : undefined}
                  className={`tnum inline-flex min-h-9 items-center rounded-pill px-4 text-sm transition-colors duration-150 ease-brand max-sm:min-h-11 ${focusRing} ${
                    active ? "bg-ink text-paper" : "text-ink-soft hover:text-ink"
                  }`}
                >
                  {RANGE_LABELS[r]}
                </Link>
              );
            })}
          </nav>
          {data.hasSample ? (
            <p className="text-sm text-ink-soft">
              {data.includeSample ? "Includes sample data." : "Sample data hidden."}{" "}
              <Link
                href={hrefWith(basePath, { sample: data.includeSample ? "hide" : null, range: data.range === "30d" ? null : data.range })}
                className={`inline-flex min-h-11 items-center font-medium text-ink underline decoration-line decoration-2 underline-offset-4 hover:decoration-ink sm:min-h-0 ${focusRing}`}
              >
                {data.includeSample ? "Hide it" : "Show it"}
              </Link>
            </p>
          ) : null}
        </div>
      </Reveal>

      <section aria-labelledby="funnel-h" className="grid gap-x-16 gap-y-10 lg:grid-cols-[minmax(0,1fr)_300px]">
        <div className="space-y-6">
          <SectionHeading id="funnel-h" title="Funnel" aside={RANGE_LABELS[data.range]} />
          <Reveal id="overview-funnel" delay={0.12}>
            <FunnelChart steps={data.steps} counts={data.funnel} />
          </Reveal>
        </div>
        <div className="space-y-6">
          <SectionHeading title="Of those started" />
          <OutcomeBar counts={data.funnel} />
          <p className="text-xs leading-5 text-ink-soft">
            Interviews end on their own after 15 minutes without activity and then count as abandoned.
          </p>
        </div>
      </section>

      <section aria-labelledby="trend-h" className="space-y-6">
        <SectionHeading id="trend-h" title="Daily trend" aside={data.range === "all" ? "Up to 90 days, UTC" : "UTC days"} />
        <TrendChart points={data.trend} />
      </section>

      <section aria-labelledby="recent-h" className="space-y-2">
        <SectionHeading
          id="recent-h"
          title="Recent interviews"
          aside={
            <Link href={candidatesHref} className={`${primaryButton} min-h-9 max-sm:min-h-11`}>
              All candidates <ArrowShift />
            </Link>
          }
        />
        {data.recent.length === 0 ? (
          <EmptyInterviews />
        ) : (
          <ul className="divide-y divide-line">
            {data.recent.map((r) => (
              <RecentRow key={r.id} row={r} now={now} href={`${detailBase}${r.id}`} />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function RecentRow({ row, now, href }: { row: InterviewSummary; now: Date; href: string }) {
  return (
    <li>
      <Link
        href={href}
        className={`-mx-3 grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 rounded-md px-3 py-4 transition-colors duration-150 ease-brand hover:bg-white/70 md:grid-cols-[auto_minmax(0,1.4fr)_minmax(0,1fr)_7.5rem_4rem_6.5rem] ${focusRing}`}
      >
        <InitialsAvatar initials={initials(row.name, row.email)} size="sm" />
        <span className="min-w-0">
          <span className="flex items-center gap-2">
            <span className="truncate text-sm font-medium text-ink">{row.name}</span>
            {row.isDemo ? <SampleChip /> : null}
          </span>
          <span className="block truncate text-xs text-ink-soft">{row.email}</span>
        </span>
        <span className="hidden truncate text-sm text-ink-soft md:block">
          {row.trackTitle} · {LEVEL_LABELS[row.level]}
        </span>
        <span className="md:justify-self-start">
          <StatusBadge status={row.status} />
        </span>
        <span className="tnum col-start-2 text-sm text-ink md:col-start-auto md:text-right">
          {row.overallPercent === null ? <span className="text-ink-soft">–</span> : formatPercent(row.overallPercent, 0)}
          <span className="text-xs text-ink-soft md:hidden"> · {row.trackTitle} · {timeAgo(row.startedAt, now)}</span>
        </span>
        <span className="tnum hidden text-right text-xs text-ink-soft md:block">{timeAgo(row.startedAt, now)}</span>
      </Link>
    </li>
  );
}
