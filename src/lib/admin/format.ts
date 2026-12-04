// Pure formatting and small derivations for the admin dashboard. Safe on server and client.
import type { FunnelCounts, FunnelStep, InterviewStatusKey, LevelKey, ProgressInfo, QuestionSource, RangeKey } from "./types";

export const RANGE_LABELS: Record<RangeKey, string> = { "7d": "7 days", "30d": "30 days", all: "All time" };
export const STATUS_LABELS: Record<InterviewStatusKey, string> = {
  completed: "Completed",
  in_progress: "In progress",
  abandoned: "Abandoned",
};
export const LEVEL_LABELS: Record<LevelKey, string> = { intern: "Intern", junior: "Junior", mid: "Mid", senior: "Senior" };
export const SOURCE_LABELS: Record<QuestionSource, string> = { bank: "Bank", tailored: "Tailored", resume: "Resume" };

const nf = new Intl.NumberFormat("en-US");

export function formatCount(n: number): string {
  return nf.format(Math.round(n));
}

/** 62.5 -> "62.5%", 70 -> "70%", null -> "–". */
export function formatPercent(p: number | null | undefined, digits = 1): string {
  if (p === null || p === undefined || !Number.isFinite(p)) return "–";
  const f = 10 ** digits;
  const r = Math.round(p * f) / f;
  return `${Number.isInteger(r) ? r.toFixed(0) : r.toFixed(digits)}%`;
}

/** 0-100 conversion between two counts, or null when the base is 0. */
export function conversion(from: number, to: number): number | null {
  if (from <= 0) return null;
  return Math.round((to / from) * 1000) / 10;
}

export function buildFunnelSteps(c: FunnelCounts): FunnelStep[] {
  return [
    { key: "visitors", label: "Visitors", count: c.visitors, conversion: null },
    { key: "signedIn", label: "Signed in", count: c.signedIn, conversion: conversion(c.visitors, c.signedIn) },
    { key: "started", label: "Started", count: c.started, conversion: conversion(c.signedIn, c.started) },
    { key: "completed", label: "Completed", count: c.completed, conversion: conversion(c.started, c.completed) },
  ];
}

/** "34 min", "1 h 05 min", "45 s", null -> "–". */
export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return "–";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min`;
}

/** Compact answer time: "48 s", "2 min 10 s". */
export function formatAnswerTime(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return "";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  const rest = s % 60;
  return rest ? `${m} min ${rest} s` : `${m} min`;
}

/** "just now", "5 min ago", "3 h ago", "2 days ago", then a short date. */
export function timeAgo(iso: string, now: Date): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "–";
  const diff = Math.max(0, now.getTime() - t);
  const min = Math.floor(diff / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.floor(h / 24);
  if (d < 14) return `${d} day${d === 1 ? "" : "s"} ago`;
  return formatDate(iso);
}

const dateFmt = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const dateTimeFmt = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
  timeZone: "UTC",
});
const timeFmt = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false, timeZone: "UTC" });
const dayFmt = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

/** Dates are shown in UTC so server and client render the same text. */
export function formatDate(iso: string | null | undefined): string {
  if (!iso) return "–";
  return dateFmt.format(new Date(iso));
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "–";
  return `${dateTimeFmt.format(new Date(iso))} UTC`;
}

export function formatTime(iso: string): string {
  return timeFmt.format(new Date(iso));
}

export function formatDay(isoDate: string): string {
  return dayFmt.format(new Date(`${isoDate}T00:00:00Z`));
}

/** "Mara Lind" -> "ML"; falls back to the email's first letter. */
export function initials(name: string | null | undefined, email: string): string {
  const parts = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (email[0] ?? "?").toUpperCase();
}

/** Where an interview is, as data plus a short sentence. */
export function progressInfo(args: {
  status: InterviewStatusKey;
  stage: "intro" | "core" | "closing";
  currentIndex: number;
  total: number;
  round: QuestionSource | null;
}): ProgressInfo {
  const total = Math.max(args.total, 0);
  if (args.status === "completed") {
    const answered = total;
    return {
      stage: "done",
      current: null,
      total,
      round: null,
      left: 0,
      text: total ? `All ${answered} questions answered` : "Finished",
    };
  }
  const verb = args.status === "in_progress" ? "Now on" : "Stopped at";
  if (args.stage === "intro") {
    return {
      stage: "intro",
      current: null,
      total,
      round: null,
      left: total,
      text: args.status === "in_progress" ? "In the introduction" : `Stopped in the introduction${total ? `, ${total} questions left` : ""}`,
    };
  }
  if (args.stage === "closing") {
    return {
      stage: "core",
      current: total,
      total,
      round: null,
      left: 0,
      text: args.status === "in_progress" ? "Taking the candidate's questions" : "Stopped while taking the candidate's questions",
    };
  }
  const current = Math.min(args.currentIndex + 1, Math.max(total, 1));
  const left = Math.max(0, total - args.currentIndex);
  const round = args.round ? `, ${args.round === "bank" ? "bank" : args.round} round` : "";
  return {
    stage: "core",
    current,
    total,
    round: args.round,
    left,
    text: `${verb} question ${current} of ${total}${round}, ${left} left`,
  };
}

/** Split text into plain and highlighted parts for evidence quotes (case-insensitive, non-overlapping). */
export function highlightSegments(text: string, quotes: string[]): { text: string; mark: boolean }[] {
  const ranges: [number, number][] = [];
  const lower = text.toLowerCase();
  for (const q of quotes) {
    const needle = q.trim().toLowerCase();
    if (needle.length < 3) continue;
    let from = 0;
    while (from <= lower.length) {
      const i = lower.indexOf(needle, from);
      if (i < 0) break;
      ranges.push([i, i + needle.length]);
      from = i + needle.length;
    }
  }
  if (!ranges.length) return [{ text, mark: false }];
  ranges.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const merged: [number, number][] = [];
  for (const r of ranges) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([...r]);
  }
  const out: { text: string; mark: boolean }[] = [];
  let pos = 0;
  for (const [a, b] of merged) {
    if (a > pos) out.push({ text: text.slice(pos, a), mark: false });
    out.push({ text: text.slice(a, b), mark: true });
    pos = b;
  }
  if (pos < text.length) out.push({ text: text.slice(pos), mark: false });
  return out;
}

export const FLAG_LABELS: Record<string, string> = {
  off_topic: "Off topic",
  possible_external_assist: "Possible outside help",
  injection_attempt: "Instruction in answer",
  other: "Other",
};

export const SIGNAL_LABELS: Record<string, string> = {
  focus_lost: "Focus left the page",
  paste: "Pasted text",
  instant_long_answer: "Fast long answer",
  long_gap: "Long gap",
};

/** "Why this was asked": the interviewer's move, in plain words. Admin-only. */
export const DECISION_LABELS: Record<string, string> = {
  probe_gap: "Probed the main gap",
  ask_example: "Asked for a real example",
  dig_claim: "Dug into a claim",
  scenario: "Raised the difficulty with a scenario",
  simpler: "Offered a simpler angle",
  comfort: "Eased the pressure",
  redirect: "Steered back to the question",
  clarify: "Answered the candidate's question",
  repair: "Repeated in simpler words",
  boundary: "Set a boundary",
  pause: "Stopped the interview kindly",
  move_on: "Moved on",
  intro: "Opening",
  first_question: "First planned question",
  next_question: "Next planned question",
  wrap_up: "Started wrapping up",
  candidate_questions: "Invited the candidate's questions",
  closing: "Closing",
  moment: "Gave the candidate time",
  didnt_catch: "Didn't catch the answer",
  ended: "Ended the interview",
};

export function decisionLabel(decision: string): string {
  return DECISION_LABELS[decision] ?? decision.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
}

/** How the brain read the answer before a reply. Admin-only, never shown to candidates. */
export const QUALITY_LABELS: Record<string, string> = {
  strong: "strong",
  partial: "partial",
  shallow: "shallow",
  textbook: "textbook",
  inaccurate: "inaccurate",
  off_topic: "off topic",
  dont_know: "didn't know",
  rambling: "rambling",
  question: "asked a question",
  blank: "blank",
};

export const NOTE_KIND_LABELS: Record<string, string> = {
  comfort: "Comfort",
  adaptation: "Difficulty",
  skip: "Time budget",
  boundary: "Boundary",
  injection: "Instructions ignored",
  sensitive: "Personal detail",
};

export function difficultyText(d: number): string {
  if (d >= 2) return "Raised two notches";
  if (d === 1) return "Raised one notch";
  if (d === 0) return "As planned";
  if (d === -1) return "Eased one notch";
  return "Eased two notches";
}

/** p-th percentile (nearest rank) of a list, or null when empty. */
export function percentile(xs: number[], p: number): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))];
}

export function formatMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return "–";
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}
