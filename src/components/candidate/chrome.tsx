// Candidate page chrome: skip link, wordmark, header, footer, and shared button styles.
// Server-safe (no hooks). The account slot is passed in so the dev preview can use fixtures.
import { ArrowRight } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

export const focusRing = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink";

/** Primary action: ink pill with a coral arrow that shifts on hover. */
export const primaryCta = `group inline-flex min-h-12 items-center justify-center gap-2.5 rounded-pill bg-ink px-6 text-base font-medium text-paper transition-[background-color,opacity] duration-150 ease-brand hover:bg-[#1c362b] disabled:cursor-not-allowed disabled:opacity-50 ${focusRing}`;

export const secondaryCta = `inline-flex min-h-12 items-center justify-center gap-2 rounded-pill border border-line bg-white/60 px-5 text-base font-medium text-ink transition-colors duration-150 ease-brand hover:border-ink/30 hover:bg-white disabled:cursor-not-allowed disabled:opacity-50 ${focusRing}`;

export const textLink = `inline-flex min-h-11 items-center gap-1.5 rounded-sm text-base font-medium text-ink underline decoration-line decoration-2 underline-offset-[6px] transition-colors duration-150 ease-brand hover:decoration-ink ${focusRing}`;

/** A quiet text button (underlined), for secondary choices that should not compete with the moment. */
export const quietButton = `inline-flex min-h-11 items-center gap-2 rounded-pill px-3 text-sm font-medium text-ink underline decoration-line decoration-2 underline-offset-[6px] transition-colors duration-150 ease-brand hover:decoration-ink ${focusRing}`;

export function Arrow() {
  return (
    <ArrowRight
      aria-hidden
      size={18}
      strokeWidth={2}
      className="shrink-0 text-coral transition-transform duration-200 ease-brand group-hover:translate-x-1 motion-reduce:group-hover:translate-x-0"
    />
  );
}

export function SkipLink({ href = "#main" }: { href?: string }) {
  return (
    <a
      href={href}
      className="sr-only z-50 rounded-pill bg-ink px-4 py-3 text-sm font-medium text-paper focus:not-sr-only focus:fixed focus:left-4 focus:top-3"
    >
      Skip to content
    </a>
  );
}

export function Wordmark({ href = "/" }: { href?: string }) {
  return (
    <Link href={href} className={`flex min-h-11 shrink-0 items-center rounded-sm ${focusRing}`} aria-label="Workforce, home">
      <span className="font-display text-xl font-medium tracking-tight text-ink sm:text-[1.375rem]">Workforce</span>
    </Link>
  );
}

/** Marks every candidate page as a demo. */
export function DemoChip() {
  return (
    <span className="inline-flex items-center rounded-pill border border-dashed border-stone px-2.5 py-0.5 text-xs font-medium tracking-wide text-ink-soft">
      Demo
    </span>
  );
}

export function SiteHeader({ account, sticky = true, wide = false }: { account?: ReactNode; sticky?: boolean; wide?: boolean }) {
  return (
    <header className={`${sticky ? "sticky top-0" : ""} z-30 shrink-0 border-b border-line bg-paper`}>
      <SkipLink />
      <div className={`mx-auto flex h-16 w-full items-center gap-3 px-6 lg:px-10 ${wide ? "" : "max-w-[1200px]"}`}>
        <Wordmark />
        <DemoChip />
        <div className="ml-auto flex items-center">{account}</div>
      </div>
    </header>
  );
}

/** Fixed-size stand-in while the account slot streams in, so the header never shifts. */
export function AccountPlaceholder() {
  return <span aria-hidden className="block size-11" />;
}

export function SignInLink() {
  return (
    <Link href="/sign-in" className={`inline-flex min-h-11 items-center rounded-pill px-4 text-sm font-medium text-ink transition-colors duration-150 ease-brand hover:bg-stone-wash ${focusRing}`}>
      Sign in
    </Link>
  );
}

export function SiteFooter() {
  return (
    <footer className="border-t border-line">
      <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-2 px-6 py-10 text-sm text-ink-soft sm:flex-row sm:items-center sm:justify-between lg:px-10">
        <p>
          <span className="font-display text-base text-ink">Workforce</span> <span aria-hidden>·</span> a private demo with made-up data.
        </p>
        <p>The interviewer is an AI. A person reads every report.</p>
      </div>
    </footer>
  );
}

/** Small uppercase label above a section title, with an optional numeral. */
export function Eyebrow({ n, children }: { n?: string; children: ReactNode }) {
  return (
    <p className="flex items-center gap-3 text-xs font-medium uppercase tracking-[0.16em] text-ink-soft">
      {n ? <span className="tnum text-coral-ink">{n}</span> : null}
      {n ? <span aria-hidden className="h-px w-6 bg-line" /> : null}
      <span>{children}</span>
    </p>
  );
}

/** Calm notice: sage, never red. */
export function Notice({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div role="status" className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-md bg-sage px-4 py-3 text-sm text-sage-ink">
      <p>{children}</p>
      {action}
    </div>
  );
}
