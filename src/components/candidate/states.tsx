// Calm full-page states for candidate pages: not found and something went wrong. No error details,
// no red. The same 404 is shown for missing pages and for paths a visitor may not open.
import Link from "next/link";
import type { ReactNode } from "react";
import { Arrow, primaryCta, secondaryCta } from "./chrome";

function Mark({ kind }: { kind: "lost" | "error" }) {
  return (
    <svg aria-hidden viewBox="0 0 96 96" className="size-20 text-ink">
      <circle cx="48" cy="48" r="45" fill="none" stroke="currentColor" strokeOpacity="0.1" />
      <circle cx="48" cy="48" r="30" fill="#dce5dc" />
      {kind === "lost" ? (
        <path d="M38 52c3 3 7 4 10 4s7-1 10-4" fill="none" stroke="currentColor" strokeOpacity="0.55" strokeWidth="2" strokeLinecap="round" />
      ) : (
        <path d="M37 54h22" fill="none" stroke="currentColor" strokeOpacity="0.55" strokeWidth="2" strokeLinecap="round" />
      )}
      <circle cx="40" cy="42" r="2" fill="currentColor" fillOpacity="0.6" />
      <circle cx="56" cy="42" r="2" fill="currentColor" fillOpacity="0.6" />
      <circle cx="74" cy="24" r="4" fill="#ff6b4a" />
    </svg>
  );
}

export function PageState({ kind, eyebrow, title, body, actions }: { kind: "lost" | "error"; eyebrow: string; title: string; body: string; actions: ReactNode }) {
  return (
    <section className="mx-auto flex w-full max-w-[640px] flex-1 flex-col items-start justify-center px-6 py-20 sm:py-28">
      <Mark kind={kind} />
      <p className="mt-10 text-xs font-medium uppercase tracking-[0.16em] text-ink-soft">{eyebrow}</p>
      <h1 className="mt-4 font-display text-4xl font-medium tracking-tight text-ink">{title}</h1>
      <p className="mt-5 max-w-[34rem] text-lg leading-relaxed text-ink-soft">{body}</p>
      <div className="mt-10 flex flex-wrap items-center gap-3">{actions}</div>
    </section>
  );
}

export function NotFoundState() {
  return (
    <PageState
      kind="lost"
      eyebrow="Not found"
      title="This page isn't here."
      body="The address may be mistyped, or the page may have moved."
      actions={
        <Link href="/" className={primaryCta}>
          Go to the start
          <Arrow />
        </Link>
      }
    />
  );
}

export function ErrorState({ onRetry }: { onRetry?: () => void }) {
  return (
    <PageState
      kind="error"
      eyebrow="Something went wrong"
      title="This page didn't load."
      body="It is usually a short network hiccup. If you were in an interview, your place is kept: trying again picks up where you were."
      actions={
        <>
          {onRetry ? (
            <button type="button" onClick={onRetry} className={primaryCta}>
              Try again
              <Arrow />
            </button>
          ) : null}
          <Link href="/" className={secondaryCta}>
            Go to the start
          </Link>
        </>
      }
    />
  );
}
