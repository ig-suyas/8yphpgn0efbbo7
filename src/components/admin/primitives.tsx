// Small presentational building blocks for the admin dashboard. No hooks, no data access.
import { ArrowRight } from "lucide-react";
import type { ReactNode } from "react";
import { STATUS_LABELS } from "@/lib/admin/format";
import type { InterviewStatusKey, ReportState } from "@/lib/admin/types";

export const focusRing = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink";

export const primaryButton = `group inline-flex min-h-11 items-center justify-center gap-2 rounded-pill bg-ink px-5 text-sm font-medium text-paper transition-[background-color,opacity] duration-150 ease-brand hover:bg-[#1c362b] disabled:cursor-not-allowed disabled:opacity-50 ${focusRing}`;

export const secondaryButton = `inline-flex min-h-11 items-center justify-center gap-2 rounded-pill border border-line bg-white/60 px-4 text-sm font-medium text-ink transition-colors duration-150 ease-brand hover:border-ink/30 hover:bg-white disabled:cursor-not-allowed disabled:opacity-50 ${focusRing}`;

export const quietButton = `inline-flex min-h-11 items-center justify-center gap-2 rounded-pill px-3 text-sm font-medium text-ink-soft transition-colors duration-150 ease-brand hover:bg-stone-wash hover:text-ink ${focusRing}`;

export const inputClass = `min-h-11 w-full rounded-md border border-line bg-white px-3 text-sm text-ink placeholder:text-ink-soft/80 transition-colors duration-150 ease-brand hover:border-ink/30 ${focusRing}`;

/** The primary-button arrow: shifts right on hover (respects reduced motion via globals.css). */
export function ArrowShift() {
  return (
    <ArrowRight
      aria-hidden
      size={16}
      strokeWidth={2}
      className="text-coral transition-transform duration-200 ease-brand group-hover:translate-x-1 motion-reduce:group-hover:translate-x-0"
    />
  );
}

const STATUS_STYLE: Record<InterviewStatusKey, { wrap: string; dot: string }> = {
  completed: { wrap: "bg-sage text-sage-ink", dot: "bg-sage-ink" },
  in_progress: { wrap: "bg-coral-wash text-coral-ink", dot: "bg-coral" },
  abandoned: { wrap: "bg-stone-wash text-ink-soft", dot: "bg-stone" },
};

export function StatusBadge({ status }: { status: InterviewStatusKey }) {
  const s = STATUS_STYLE[status];
  return (
    <span className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-pill px-2.5 py-0.5 text-xs font-medium ${s.wrap}`}>
      <span aria-hidden className={`size-1.5 rounded-full ${s.dot}`} />
      {STATUS_LABELS[status]}
    </span>
  );
}

const REPORT_LABEL: Record<ReportState, string> = {
  ok: "Scored",
  pending_retry: "Scoring pending",
  failed: "Scoring pending",
  not_scored: "Not scored yet",
};

export function ReportBadge({ state }: { state: ReportState }) {
  const calm = state === "ok" ? "bg-sage text-sage-ink" : "bg-stone-wash text-ink-soft";
  return <span className={`inline-flex rounded-pill px-2.5 py-0.5 text-xs font-medium ${calm}`}>{REPORT_LABEL[state]}</span>;
}

/** Marks rows that come from `npm run seed:demo`. */
export function SampleChip() {
  return (
    <span
      title="Sample data from the demo seed"
      className="inline-flex items-center rounded-pill border border-dashed border-stone px-2 py-px text-xs font-medium leading-4 tracking-wide text-ink-soft"
    >
      Sample
    </span>
  );
}

export function Chip({ children }: { children: ReactNode }) {
  return <span className="inline-flex items-center rounded-pill bg-stone-wash px-2.5 py-0.5 text-xs font-medium text-ink-soft">{children}</span>;
}

export function Eyebrow({ children }: { children: ReactNode }) {
  return <p className="text-xs font-medium uppercase tracking-[0.14em] text-ink-soft">{children}</p>;
}

export function SectionHeading({ title, aside, id }: { title: string; aside?: ReactNode; id?: string }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2 border-b border-line pb-3">
      <h2 id={id} className="font-display text-xl font-medium tracking-tight text-ink">
        {title}
      </h2>
      {aside ? <div className="text-sm text-ink-soft">{aside}</div> : null}
    </div>
  );
}

export function InitialsAvatar({ initials, size = "md" }: { initials: string; size?: "sm" | "md" | "lg" }) {
  const dims = size === "lg" ? "size-14 text-lg" : size === "sm" ? "size-8 text-xs" : "size-10 text-sm";
  return (
    <span aria-hidden className={`inline-flex shrink-0 items-center justify-center rounded-full bg-sage font-medium text-sage-ink ${dims}`}>
      {initials}
    </span>
  );
}

/** Label / value pair for metadata lists. */
export function Meta({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-ink-soft">{label}</dt>
      <dd className="tnum mt-0.5 break-words text-sm text-ink">{children}</dd>
    </div>
  );
}
