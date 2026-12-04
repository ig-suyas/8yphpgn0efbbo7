// Small status label: a dot and a word on a flat tint. Tones map to the status tokens.
import type { ReactNode } from "react";

export type BadgeTone = "neutral" | "accent" | "ok" | "progress" | "warn" | "danger";

const tones: Record<BadgeTone, { box: string; dot: string }> = {
  neutral: { box: "bg-mist text-ink-soft", dot: "bg-ink-soft" },
  accent: { box: "bg-accent-wash text-accent-ink", dot: "bg-accent" },
  ok: { box: "bg-ok-wash text-ok", dot: "bg-ok" },
  progress: { box: "bg-progress-wash text-progress", dot: "bg-progress" },
  warn: { box: "bg-warn-wash text-warn", dot: "bg-warn" },
  danger: { box: "bg-danger-wash text-danger", dot: "bg-danger" },
};

export function Badge({ tone = "neutral", dot = true, children, className = "" }: { tone?: BadgeTone; dot?: boolean; children: ReactNode; className?: string }) {
  const t = tones[tone];
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-pill px-2.5 py-0.5 text-caption font-semibold ${t.box} ${className}`}>
      {dot ? <span aria-hidden className={`size-1.5 rounded-full ${t.dot}`} /> : null}
      {children}
    </span>
  );
}
