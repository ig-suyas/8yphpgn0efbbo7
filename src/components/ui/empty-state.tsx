// Empty, no-results and calm error states: a small line mark, one title, one sentence, at most one action.
import type { ReactNode } from "react";

export function EmptyState({ title, body, action, className = "" }: { title: string; body?: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <div className={`flex flex-col items-start gap-4 rounded-lg border border-dashed border-line-strong px-6 py-10 sm:px-10 ${className}`}>
      <svg aria-hidden viewBox="0 0 40 40" width="40" height="40" className="text-ink-soft">
        <rect x="7" y="5" width="26" height="30" rx="3" fill="none" stroke="currentColor" strokeWidth="1.5" />
        <path d="M13 14h14M13 20h10" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        <circle cx="29" cy="29" r="6" fill="var(--paper)" stroke="var(--accent)" strokeWidth="1.5" />
      </svg>
      <div className="flex flex-col gap-1.5">
        <h3 className="text-h3 font-semibold">{title}</h3>
        {body ? <p className="max-w-[46ch] text-body text-ink-soft">{body}</p> : null}
      </div>
      {action}
    </div>
  );
}
