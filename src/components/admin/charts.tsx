// Hand-made SVG charts for the overview (no chart library). Each chart is aria-hidden and paired with
// a visually hidden table that carries the same numbers.
import { conversion, formatCount, formatDay, formatPercent } from "@/lib/admin/format";
import type { FunnelCounts, FunnelStep, TrendPoint } from "@/lib/admin/types";
import { CountUp } from "./motion";

const STEP_FILL: Record<FunnelStep["key"], string> = {
  visitors: "fill-ink/15",
  signedIn: "fill-ink/30",
  started: "fill-ink/55",
  completed: "fill-coral",
};

export function FunnelChart({ steps, counts }: { steps: FunnelStep[]; counts: FunnelCounts }) {
  const max = Math.max(1, ...steps.map((s) => s.count));
  return (
    <figure aria-labelledby="funnel-caption" className="m-0">
      <figcaption id="funnel-caption" className="sr-only">
        Funnel from visitors to completed interviews, with conversion between steps.
      </figcaption>
      <ol className="space-y-0" aria-hidden>
        {steps.map((s, i) => {
          const w = Math.max(s.count > 0 ? 0.6 : 0, (s.count / max) * 100);
          return (
            <li key={s.key}>
              {i > 0 ? (
                <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-3 py-1.5 sm:grid-cols-[8.5rem_minmax(0,1fr)_7rem] sm:gap-5">
                  <span />
                  <span className="tnum pl-1 text-xs text-ink-soft">
                    {s.conversion === null ? "–" : `${formatPercent(s.conversion)} of ${steps[i - 1].label.toLowerCase()}`}
                  </span>
                </div>
              ) : null}
              <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-3 sm:grid-cols-[8.5rem_minmax(0,1fr)_7rem] sm:gap-5">
                <span className="text-sm text-ink">{s.label}</span>
                <div className="flex items-center gap-3">
                  <svg viewBox="0 0 100 10" preserveAspectRatio="none" className="h-7 min-w-0 flex-1 overflow-visible">
                    <rect x="0" y="0" width="100" height="10" rx="0" className="fill-ink/[0.04]" />
                    <rect x="0" y="0" width={w} height="10" className={STEP_FILL[s.key]} />
                  </svg>
                  <span className="font-display text-lg font-medium text-ink sm:hidden">
                    <CountUp id={`funnel-m-${s.key}`} value={s.count} />
                  </span>
                </div>
                <span className="hidden text-right font-display text-2xl font-medium tracking-tight text-ink sm:block">
                  <CountUp id={`funnel-${s.key}`} value={s.count} />
                </span>
              </div>
            </li>
          );
        })}
      </ol>
      <div className="sr-only"><table>
        <caption>Interview funnel</caption>
        <thead>
          <tr>
            <th scope="col">Step</th>
            <th scope="col">Count</th>
            <th scope="col">Of previous step</th>
          </tr>
        </thead>
        <tbody>
          {steps.map((s) => (
            <tr key={s.key}>
              <th scope="row">{s.label}</th>
              <td>{formatCount(s.count)}</td>
              <td>{s.conversion === null ? "–" : formatPercent(s.conversion)}</td>
            </tr>
          ))}
          <tr>
            <th scope="row">Abandoned</th>
            <td>{formatCount(counts.abandoned)}</td>
            <td>{formatPercent(conversion(counts.started, counts.abandoned))} of started</td>
          </tr>
          <tr>
            <th scope="row">In progress</th>
            <td>{formatCount(counts.inProgress)}</td>
            <td>{formatPercent(conversion(counts.started, counts.inProgress))} of started</td>
          </tr>
        </tbody>
      </table></div>
    </figure>
  );
}

/** Started interviews split by outcome, as one stacked bar with a legend. */
export function OutcomeBar({ counts }: { counts: FunnelCounts }) {
  const total = counts.started;
  const parts = [
    { key: "completed", label: "Completed", n: counts.completed, fill: "fill-coral", dot: "bg-coral" },
    { key: "in_progress", label: "In progress", n: counts.inProgress, fill: "fill-ink/55", dot: "bg-ink/55" },
    { key: "abandoned", label: "Abandoned", n: counts.abandoned, fill: "fill-stone/40", dot: "bg-stone/40" },
  ];
  let x = 0;
  return (
    <div>
      <svg aria-hidden viewBox="0 0 100 4" preserveAspectRatio="none" className="h-3 w-full rounded-pill">
        <rect width="100" height="4" className="fill-ink/[0.04]" />
        {total > 0
          ? parts.map((p) => {
              const w = (p.n / total) * 100;
              const r = <rect key={p.key} x={x} y="0" width={w} height="4" className={p.fill} />;
              x += w;
              return r;
            })
          : null}
      </svg>
      <dl className="mt-4 grid grid-cols-3 gap-4">
        {parts.map((p) => (
          <div key={p.key} className="min-w-0">
            <dt className="flex items-center gap-2 text-xs text-ink-soft">
              <span aria-hidden className={`size-2 shrink-0 rounded-full ${p.dot}`} />
              {p.label}
            </dt>
            <dd className="tnum mt-1 text-sm text-ink">
              <span className="font-medium">{formatCount(p.n)}</span>
              <span className="text-ink-soft"> · {formatPercent(conversion(total, p.n), 0)}</span>
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

const SERIES = [
  { key: "visitors", label: "Visitors", stroke: "stroke-ink-soft", width: 1.5, dash: "4 4", swatch: "border-ink-soft border-dashed" },
  { key: "started", label: "Started", stroke: "stroke-ink", width: 2, dash: undefined, swatch: "border-ink" },
  { key: "completed", label: "Completed", stroke: "stroke-coral", width: 2.25, dash: undefined, swatch: "border-coral" },
] as const;

/** Small daily trend: three lines on one scale. */
export function TrendChart({ points }: { points: TrendPoint[] }) {
  const W = 600;
  const Hh = 160;
  const max = Math.max(1, ...points.flatMap((p) => [p.visitors, p.started, p.completed]));
  const niceMax = max <= 4 ? 4 : Math.ceil(max / 4) * 4;
  const step = points.length > 1 ? W / (points.length - 1) : W;
  const y = (v: number) => Hh - (v / niceMax) * Hh;
  const path = (key: "visitors" | "started" | "completed") =>
    points.map((p, i) => `${i === 0 ? "M" : "L"}${(i * step).toFixed(2)},${y(p[key]).toFixed(2)}`).join(" ");
  const totals = {
    visitors: points.reduce((n, p) => n + p.visitors, 0),
    started: points.reduce((n, p) => n + p.started, 0),
    completed: points.reduce((n, p) => n + p.completed, 0),
  };
  const ticks = [niceMax, niceMax / 2, 0];
  const mid = points[Math.floor((points.length - 1) / 2)];

  return (
    <figure className="m-0">
      <ul className="mb-5 flex flex-wrap gap-x-6 gap-y-2" aria-hidden>
        {SERIES.map((s) => (
          <li key={s.key} className="flex items-center gap-2 text-xs text-ink-soft">
            <span className={`w-5 border-t-2 ${s.swatch}`} />
            {s.label}
            <span className="tnum font-medium text-ink">{formatCount(totals[s.key])}</span>
          </li>
        ))}
      </ul>
      <div className="relative pl-8" aria-hidden>
        {/* As tall as the plot only (h-40 like the svg), so the ticks sit on the gridlines, clear of the dates. */}
        <div className="pointer-events-none absolute left-0 top-0 flex h-40 flex-col justify-between text-xs leading-none text-ink-soft">
          {ticks.map((t) => (
            <span key={t} className="tnum -translate-y-1/2 first:translate-y-0 last:translate-y-0">
              {formatCount(t)}
            </span>
          ))}
        </div>
        <svg viewBox={`0 0 ${W} ${Hh}`} preserveAspectRatio="none" className="h-40 w-full overflow-visible">
          {ticks.map((t) => (
            <line key={t} x1="0" x2={W} y1={y(t)} y2={y(t)} className="stroke-line" strokeWidth={1} vectorEffect="non-scaling-stroke" />
          ))}
          {SERIES.map((s) => (
            <path
              key={s.key}
              d={path(s.key)}
              fill="none"
              className={s.stroke}
              strokeWidth={s.width}
              strokeDasharray={s.dash}
              strokeLinejoin="round"
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
            />
          ))}
        </svg>
        {points.length ? (
          <div className="tnum mt-2 flex justify-between text-xs text-ink-soft">
            <span>{formatDay(points[0].date)}</span>
            {points.length > 2 ? <span>{formatDay(mid.date)}</span> : null}
            <span>{formatDay(points[points.length - 1].date)}</span>
          </div>
        ) : null}
      </div>
      <div className="sr-only"><table>
        <caption>Daily visitors, started and completed interviews (UTC days)</caption>
        <thead>
          <tr>
            <th scope="col">Day</th>
            <th scope="col">Visitors</th>
            <th scope="col">Started</th>
            <th scope="col">Completed</th>
          </tr>
        </thead>
        <tbody>
          {points.map((p) => (
            <tr key={p.date}>
              <th scope="row">{formatDay(p.date)}</th>
              <td>{p.visitors}</td>
              <td>{p.started}</td>
              <td>{p.completed}</td>
            </tr>
          ))}
        </tbody>
      </table></div>
    </figure>
  );
}
