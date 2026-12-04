// Designed states for the admin dashboard: empty, no results, error, not found, and skeletons.
// Illustrations are hand-drawn SVG line art with the same 1.5px stroke as the lucide icons.
import Link from "next/link";
import type { ReactNode } from "react";
import { ArrowShift, primaryButton, secondaryButton } from "./primitives";

function Illustration({ kind }: { kind: "empty" | "search" | "error" | "lost" }) {
  const common = { fill: "none", stroke: "currentColor", strokeWidth: 1.5, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  return (
    <svg aria-hidden viewBox="0 0 120 88" className="h-20 w-28 text-ink-soft">
      {/* A sheet of paper, shared by every state. */}
      <rect x="30" y="10" width="54" height="68" rx="6" {...common} className="text-line" stroke="currentColor" />
      <path d="M40 26h34M40 36h26M40 46h30" {...common} className="text-stone" />
      {kind === "empty" ? <path d="M40 58h14" {...common} className="text-coral" /> : null}
      {kind === "search" ? (
        <g {...common}>
          <circle cx="78" cy="56" r="11" />
          <path d="m86 64 9 9" />
          <path d="M74 56h8" className="text-coral" />
        </g>
      ) : null}
      {kind === "error" ? (
        <g {...common}>
          <path d="M70 52c4-6 12-6 16 0" />
          <path d="M78 62v.01" strokeWidth={2.5} className="text-coral" />
        </g>
      ) : null}
      {kind === "lost" ? (
        <g {...common}>
          <path d="M66 58c4 4 10 4 14 0" />
          <path d="M64 50v.01M82 50v.01" strokeWidth={2.5} />
          <path d="M92 20c4 2 6 6 5 10" className="text-coral" />
        </g>
      ) : null}
    </svg>
  );
}

export function StateBlock({
  kind,
  title,
  body,
  action,
  headingAs: Heading = "h3",
}: {
  kind: "empty" | "search" | "error" | "lost";
  title: string;
  body: ReactNode;
  action?: ReactNode;
  /** "h1" when the block is the whole page. */
  headingAs?: "h1" | "h3";
}) {
  return (
    <div className="flex flex-col items-center px-6 py-16 text-center">
      <Illustration kind={kind} />
      <Heading className="mt-5 font-display text-lg font-medium text-ink">{title}</Heading>
      <p className="mt-2 max-w-sm text-sm text-ink-soft">{body}</p>
      {action ? <div className="mt-6">{action}</div> : null}
    </div>
  );
}

export function EmptyInterviews({ sampleHint = true }: { sampleHint?: boolean }) {
  return (
    <StateBlock
      kind="empty"
      title="No interviews yet"
      body={
        sampleHint ? (
          <>
            They show up here once a candidate starts one. To explore the dashboard first, run{" "}
            <code className="rounded bg-stone-wash px-1 py-0.5 text-xs text-ink">npm run seed:demo</code>.
          </>
        ) : (
          "They show up here once a candidate starts one."
        )
      }
    />
  );
}

export function NoResults({ clearHref }: { clearHref: string }) {
  return (
    <StateBlock
      kind="search"
      title="Nothing matches"
      body="Try a shorter search or fewer filters."
      action={
        <Link href={clearHref} className={secondaryButton}>
          Clear filters
        </Link>
      }
    />
  );
}

export function ErrorBlock({ onRetry }: { onRetry?: () => void }) {
  return (
    <StateBlock
      kind="error"
      title="This page didn't load"
      body="The data could not be read just now. It is usually a short network hiccup."
      action={
        onRetry ? (
          <button type="button" onClick={onRetry} className={primaryButton}>
            Try again <ArrowShift />
          </button>
        ) : null
      }
    />
  );
}

export function NotFoundBlock({ homeHref = "/", headingAs }: { homeHref?: string; headingAs?: "h1" | "h3" }) {
  return (
    <StateBlock
      headingAs={headingAs}
      kind="lost"
      title="Page not found"
      body="The page you asked for isn't here."
      action={
        <Link href={homeHref} className={secondaryButton}>
          Go to the start
        </Link>
      }
    />
  );
}

// ---------- Skeletons (shaped like the final layout) ----------

const Bar = ({ className }: { className: string }) => <div aria-hidden className={`skeleton ${className}`} />;

export function OverviewSkeleton() {
  return (
    <div role="status" aria-live="polite" aria-label="Loading overview" className="space-y-14">
      <div className="space-y-4">
        <Bar className="h-3 w-24" />
        <Bar className="h-10 w-80 max-w-full" />
        <Bar className="h-4 w-96 max-w-full" />
      </div>
      <div className="space-y-5">
        {[100, 62, 44, 30].map((w) => (
          <div key={w} className="grid grid-cols-[7rem_1fr] items-center gap-4 sm:grid-cols-[9rem_1fr_6rem]">
            <Bar className="h-4 w-20" />
            <Bar className="h-7" />
            <Bar className="hidden h-4 w-14 sm:block" />
          </div>
        ))}
      </div>
      <Bar className="h-40 w-full" />
      <span className="sr-only">Loading…</span>
    </div>
  );
}

export function TableSkeleton({ rows = 8 }: { rows?: number }) {
  return (
    <div role="status" aria-live="polite" aria-label="Loading candidates" className="divide-y divide-line border-y border-line">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-center gap-4 py-4">
          <Bar className="size-8 rounded-full" />
          <div className="flex-1 space-y-2">
            <Bar className="h-3.5 w-40" />
            <Bar className="h-3 w-56 max-w-full" />
          </div>
          <Bar className="hidden h-5 w-20 rounded-full sm:block" />
          <Bar className="hidden h-4 w-12 md:block" />
        </div>
      ))}
      <span className="sr-only">Loading…</span>
    </div>
  );
}

export function DetailSkeleton() {
  return (
    <div role="status" aria-live="polite" aria-label="Loading candidate" className="space-y-10">
      <div className="flex items-center gap-4">
        <Bar className="size-14 rounded-full" />
        <div className="space-y-2">
          <Bar className="h-8 w-64 max-w-full" />
          <Bar className="h-4 w-48" />
        </div>
      </div>
      <div className="grid gap-10 lg:grid-cols-[1fr_320px]">
        <div className="space-y-6">
          {[0, 1, 2].map((k) => (
            <div key={k} className="space-y-3">
              <Bar className="h-5 w-3/4" />
              <Bar className="h-3 w-full" />
              <Bar className="h-3 w-5/6" />
            </div>
          ))}
        </div>
        <Bar className="h-64" />
      </div>
      <span className="sr-only">Loading…</span>
    </div>
  );
}
