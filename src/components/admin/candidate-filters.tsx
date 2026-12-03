"use client";
// Search, filters and sort for the candidates list. Updates the URL; the server renders the results.
import { ChevronDown, Search, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { LEVEL_LABELS, STATUS_LABELS } from "@/lib/admin/format";
import { listHref } from "@/lib/admin/links";
import type { ListQuery } from "@/lib/admin/types";
import { focusRing, inputClass } from "./primitives";

const SORTS = [
  { value: "started:desc", label: "Newest first" },
  { value: "started:asc", label: "Oldest first" },
  { value: "activity:desc", label: "Last activity" },
  { value: "name:asc", label: "Name A to Z" },
] as const;

const selectClass = `${inputClass} appearance-none pr-9`;

export function CandidateFilters({
  query,
  tracks,
  basePath,
  hasSample,
}: {
  query: ListQuery;
  tracks: { id: string; title: string }[];
  basePath: string;
  hasSample: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [text, setText] = useState(query.q);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const go = (next: Partial<ListQuery>) => {
    // Any filter change returns to page 1.
    const href = listHref(basePath, { ...query, ...next, page: 1 });
    startTransition(() => router.replace(href, { scroll: false }));
  };

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const onSearch = (value: string) => {
    setText(value);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => go({ q: value.trim() }), 300);
  };

  const active = Boolean(query.q || query.status || query.track || query.level);

  return (
    <form
      role="search"
      aria-label="Filter candidates"
      onSubmit={(e) => {
        e.preventDefault();
        go({ q: text.trim() });
      }}
      className="no-print space-y-3"
    >
      <div className="grid gap-3 md:grid-cols-[minmax(0,1.6fr)_repeat(4,minmax(0,1fr))]">
        <label className="relative block">
          <span className="sr-only">Search by name or email</span>
          <Search aria-hidden size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-soft" />
          <input
            type="search"
            value={text}
            onChange={(e) => onSearch(e.target.value)}
            placeholder="Search name or email"
            maxLength={100}
            autoComplete="off"
            className={`${inputClass} pl-9`}
          />
        </label>
        <label className="relative block">
          <span className="sr-only">Status</span>
          <select className={selectClass} value={query.status ?? ""} onChange={(e) => go({ status: (e.target.value || null) as ListQuery["status"] })}>
            <option value="">Any status</option>
            {Object.entries(STATUS_LABELS).map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
          <ChevronDown aria-hidden size={16} className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-ink-soft" />
        </label>
        <label className="relative block">
          <span className="sr-only">Track</span>
          <select className={selectClass} value={query.track ?? ""} onChange={(e) => go({ track: e.target.value || null })}>
            <option value="">Any track</option>
            {tracks.map((t) => (
              <option key={t.id} value={t.id}>
                {t.title}
              </option>
            ))}
          </select>
          <ChevronDown aria-hidden size={16} className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-ink-soft" />
        </label>
        <label className="relative block">
          <span className="sr-only">Level</span>
          <select className={selectClass} value={query.level ?? ""} onChange={(e) => go({ level: (e.target.value || null) as ListQuery["level"] })}>
            <option value="">Any level</option>
            {Object.entries(LEVEL_LABELS).map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
          <ChevronDown aria-hidden size={16} className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-ink-soft" />
        </label>
        <label className="relative block">
          <span className="sr-only">Sort</span>
          <select
            className={selectClass}
            value={`${query.sort}:${query.dir}`}
            onChange={(e) => {
              const [sort, dir] = e.target.value.split(":") as [ListQuery["sort"], ListQuery["dir"]];
              go({ sort, dir });
            }}
          >
            {SORTS.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
          <ChevronDown aria-hidden size={16} className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-ink-soft" />
        </label>
      </div>
      <div className="flex min-h-6 flex-wrap items-center gap-x-5 gap-y-2 text-sm text-ink-soft">
        {hasSample ? (
          <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 sm:min-h-0">
            <input
              type="checkbox"
              checked={query.includeSample}
              onChange={(e) => go({ includeSample: e.target.checked })}
              className={`size-4 rounded border-line accent-ink ${focusRing}`}
            />
            Show sample data
          </label>
        ) : null}
        {active ? (
          <button
            type="button"
            onClick={() => {
              setText("");
              go({ q: "", status: null, track: null, level: null });
            }}
            className={`inline-flex min-h-11 items-center gap-1 rounded-sm font-medium text-ink sm:min-h-0 ${focusRing}`}
          >
            <X aria-hidden size={14} /> Clear filters
          </button>
        ) : null}
        <span aria-live="polite" className="text-xs">
          {pending ? "Updating…" : ""}
        </span>
      </div>
    </form>
  );
}
