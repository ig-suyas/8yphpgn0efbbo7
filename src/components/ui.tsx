// Minimal shared building blocks for the phase 4 pages (real design comes in phase 6).
import type { ReactNode } from "react";

export function Shell({ children }: { children: ReactNode }) {
  return (
    <main className="flex flex-1 items-start justify-center bg-paper px-4 py-12 sm:items-center sm:py-16">
      <div className="w-full max-w-xl">{children}</div>
    </main>
  );
}

export function Card({ children }: { children: ReactNode }) {
  return <div className="rounded-xl border border-line bg-white/70 p-6 shadow-md sm:p-8">{children}</div>;
}

export function Wordmark() {
  return <p className="mb-6 font-display text-2xl font-medium tracking-tight text-ink">Workforce</p>;
}

export const buttonClass =
  "inline-flex items-center justify-center rounded-pill bg-ink px-5 py-2.5 text-sm font-medium text-paper transition-opacity duration-150 ease-brand hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink disabled:cursor-not-allowed disabled:opacity-50";

export const secondaryButtonClass =
  "inline-flex items-center justify-center rounded-pill border border-line px-5 py-2.5 text-sm font-medium text-ink transition-colors duration-150 ease-brand hover:bg-sage/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink disabled:cursor-not-allowed disabled:opacity-50";

/** Calm notice for retryable problems. Deliberately neutral colors (no red). */
export function CalmNotice({ children }: { children: ReactNode }) {
  return (
    <p role="status" className="rounded-md bg-sage px-4 py-3 text-sm text-ink">
      {children}
    </p>
  );
}
