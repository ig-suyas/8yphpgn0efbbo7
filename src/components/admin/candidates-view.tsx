// Candidates page body. Presentational: takes CandidateListData and link bases.
// Table from 1024px up; stacked cards below.
import { ChevronLeft, ChevronRight, Download } from "lucide-react";
import Link from "next/link";
import { formatCount, formatDate, formatDuration, formatPercent, initials, LEVEL_LABELS, timeAgo } from "@/lib/admin/format";
import type { CandidateListData, InterviewSummary } from "@/lib/admin/types";
import { listHref } from "@/lib/admin/links";
import { CandidateFilters } from "./candidate-filters";
import { StaggerItem, StaggerRow } from "./motion";
import { Eyebrow, focusRing, InitialsAvatar, quietButton, SampleChip, secondaryButton, StatusBadge } from "./primitives";
import { EmptyInterviews, NoResults } from "./states";

export function CandidatesView({
  data,
  now,
  basePath = "/admin/candidates",
  detailBase = "/admin/candidates/",
  exportPath = "/api/admin/candidates/export",
}: {
  data: CandidateListData;
  /** ISO time the data was read (relative times are computed from it). */
  now: string;
  basePath?: string;
  detailBase?: string;
  exportPath?: string;
}) {
  const q = data.query;
  const filtered = Boolean(q.q || q.status || q.track || q.level || !q.includeSample);
  const exportHref = listHref(exportPath, { ...q, page: 1, pageSize: 25 });
  const nowDate = new Date(now);
  const from = data.total === 0 ? 0 : (q.page - 1) * q.pageSize + 1;
  const to = Math.min(data.total, q.page * q.pageSize);

  return (
    <div className="space-y-10">
      <div className="flex flex-wrap items-end justify-between gap-6">
        <div className="space-y-3">
          <Eyebrow>Candidates</Eyebrow>
          <h1 className="font-display text-3xl font-medium tracking-tight text-ink sm:text-4xl">Every interview</h1>
          <p className="tnum text-base text-ink-soft">
            {data.total === 0 ? "No interviews match." : `${formatCount(data.total)} interview${data.total === 1 ? "" : "s"}${filtered ? " match" : ""}.`}
          </p>
        </div>
        {data.total > 0 ? (
          <a href={exportHref} className={`${secondaryButton} no-print`} download>
            <Download aria-hidden size={16} className="text-ink-soft" />
            Download CSV
          </a>
        ) : null}
      </div>

      <CandidateFilters query={q} tracks={data.tracks} basePath={basePath} hasSample={data.hasSample} />

      {data.rows.length === 0 ? (
        filtered ? (
          <NoResults clearHref={basePath} />
        ) : (
          <EmptyInterviews />
        )
      ) : (
        <>
          <CandidateTable rows={data.rows} now={nowDate} detailBase={detailBase} />
          <CandidateCards rows={data.rows} now={nowDate} detailBase={detailBase} />
          <nav aria-label="Pagination" className="no-print flex flex-wrap items-center justify-between gap-4 border-t border-line pt-5">
            <p className="tnum text-sm text-ink-soft">
              {formatCount(from)}–{formatCount(to)} of {formatCount(data.total)}
            </p>
            <div className="flex items-center gap-2">
              <PageLink href={listHref(basePath, { ...q, page: q.page - 1 })} disabled={q.page <= 1} label="Previous page">
                <ChevronLeft aria-hidden size={16} /> Previous
              </PageLink>
              <span className="tnum px-2 text-sm text-ink-soft">
                Page {q.page} of {data.pageCount}
              </span>
              <PageLink href={listHref(basePath, { ...q, page: q.page + 1 })} disabled={q.page >= data.pageCount} label="Next page">
                Next <ChevronRight aria-hidden size={16} />
              </PageLink>
            </div>
          </nav>
        </>
      )}
    </div>
  );
}

function PageLink({ href, disabled, label, children }: { href: string; disabled: boolean; label: string; children: React.ReactNode }) {
  if (disabled) {
    return (
      <span aria-disabled="true" aria-label={label} className={`${quietButton} cursor-default opacity-40 hover:bg-transparent hover:text-ink-soft`}>
        {children}
      </span>
    );
  }
  return (
    <Link href={href} aria-label={label} className={secondaryButton}>
      {children}
    </Link>
  );
}

function Score({ row }: { row: InterviewSummary }) {
  if (row.overallPercent === null) {
    return <span className="text-sm text-ink-soft">{row.pendingScores > 0 ? "Pending" : "–"}</span>;
  }
  return (
    <span className="inline-flex items-center gap-2">
      <span className="tnum text-sm font-medium text-ink">{formatPercent(row.overallPercent, 0)}</span>
      <svg aria-hidden viewBox="0 0 40 4" className="hidden h-1 w-10 xl:block">
        <rect width="40" height="4" rx="2" className="fill-ink/10" />
        <rect width={(row.overallPercent / 100) * 40} height="4" rx="2" className="fill-ink/60" />
      </svg>
    </span>
  );
}

const Count = ({ n }: { n: number }) => <span className={`tnum text-sm ${n > 0 ? "text-ink" : "text-ink-soft"}`}>{n}</span>;

function CandidateTable({ rows, now, detailBase }: { rows: InterviewSummary[]; now: Date; detailBase: string }) {
  const th = "px-3 py-3 text-left text-xs font-medium text-ink-soft first:pl-0 last:pr-0";
  const td = "px-3 py-4 align-top first:pl-0 last:pr-0";
  return (
    <div className="hidden lg:block">
      <table className="w-full table-fixed border-collapse">
        <caption className="sr-only">Candidates</caption>
        <colgroup>
          <col className="w-[24%]" />
          <col className="w-[15%]" />
          <col className="w-[21%]" />
          <col className="w-[13%]" />
          <col className="w-[8%]" />
          <col className="w-[9%]" />
          <col className="w-[5%]" />
          <col className="w-[5%]" />
        </colgroup>
        <thead className="border-b border-line">
          <tr>
            <th scope="col" className={th}>Candidate</th>
            <th scope="col" className={th}>Track</th>
            <th scope="col" className={th}>Status</th>
            <th scope="col" className={th}>Started</th>
            <th scope="col" className={`${th} text-right`}>Duration</th>
            <th scope="col" className={th}>Score</th>
            <th scope="col" className={`${th} text-right`}>
              <abbr title="Integrity signals" className="no-underline">Signals</abbr>
            </th>
            <th scope="col" className={`${th} text-right`}>
              <abbr title="AI flags" className="no-underline">Flags</abbr>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <StaggerRow key={r.id} list="candidates" index={i} className="border-b border-line transition-colors duration-150 ease-brand hover:bg-white/60">
              <td className={td}>
                <div className="flex items-start gap-3">
                  <InitialsAvatar initials={initials(r.name, r.email)} size="sm" />
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <Link href={`${detailBase}${r.id}`} className={`truncate rounded-sm text-sm font-medium text-ink hover:underline hover:decoration-line hover:underline-offset-4 ${focusRing}`}>
                        {r.name}
                      </Link>
                      {r.isDemo ? <SampleChip /> : null}
                    </div>
                    <p className="truncate text-xs text-ink-soft" title={r.email}>
                      {r.email}
                    </p>
                  </div>
                </div>
              </td>
              <td className={td}>
                <p className="truncate text-sm text-ink" title={r.trackTitle}>
                  {r.trackTitle}
                </p>
                <p className="text-xs text-ink-soft">{LEVEL_LABELS[r.level]}</p>
              </td>
              <td className={td}>
                <StatusBadge status={r.status} />
                {r.status !== "completed" ? <p className="mt-1.5 text-xs leading-5 text-ink-soft">{r.progress.text}</p> : null}
              </td>
              <td className={td}>
                <p className="tnum text-sm text-ink">{formatDate(r.startedAt)}</p>
                <p className="tnum text-xs text-ink-soft">Active {timeAgo(r.lastActivityAt, now)}</p>
              </td>
              <td className={`${td} tnum text-right text-sm text-ink`}>{formatDuration(r.durationMs)}</td>
              <td className={td}>
                <Score row={r} />
              </td>
              <td className={`${td} text-right`}>
                <Count n={r.integrityCount} />
              </td>
              <td className={`${td} text-right`}>
                <Count n={r.flagCount} />
              </td>
            </StaggerRow>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CandidateCards({ rows, now, detailBase }: { rows: InterviewSummary[]; now: Date; detailBase: string }) {
  return (
    <ul className="grid grid-cols-[minmax(0,1fr)] gap-3 md:grid-cols-[repeat(2,minmax(0,1fr))] lg:hidden">
      {rows.map((r, i) => (
        <StaggerItem key={r.id} list="candidate-cards" index={i}>
          <Link
            href={`${detailBase}${r.id}`}
            className={`block h-full rounded-lg border border-line bg-white/60 p-4 transition-colors duration-150 ease-brand hover:border-ink/25 hover:bg-white ${focusRing}`}
          >
            <div className="flex items-start gap-3">
              <InitialsAvatar initials={initials(r.name, r.email)} size="sm" />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="min-w-0 truncate text-sm font-medium text-ink">{r.name}</span>
                  {r.isDemo ? <SampleChip /> : null}
                </div>
                <p className="truncate text-xs text-ink-soft">{r.email}</p>
              </div>
              <StatusBadge status={r.status} />
            </div>
            <p className="mt-3 text-sm text-ink">
              {r.trackTitle} <span className="text-ink-soft">· {LEVEL_LABELS[r.level]}</span>
            </p>
            {r.status !== "completed" ? <p className="mt-1 text-xs text-ink-soft">{r.progress.text}</p> : null}
            <dl className="mt-4 grid grid-cols-4 gap-2 border-t border-line pt-3">
              <CardStat label="Score">
                <Score row={r} />
              </CardStat>
              <CardStat label="Duration">
                <span className="tnum text-sm text-ink">{formatDuration(r.durationMs)}</span>
              </CardStat>
              <CardStat label="Signals">
                <Count n={r.integrityCount} />
              </CardStat>
              <CardStat label="Flags">
                <Count n={r.flagCount} />
              </CardStat>
            </dl>
            <p className="tnum mt-3 text-xs text-ink-soft">
              Started {formatDate(r.startedAt)} · active {timeAgo(r.lastActivityAt, now)}
            </p>
          </Link>
        </StaggerItem>
      ))}
    </ul>
  );
}

function CardStat({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-ink-soft">{label}</dt>
      <dd className="mt-0.5">{children}</dd>
    </div>
  );
}
