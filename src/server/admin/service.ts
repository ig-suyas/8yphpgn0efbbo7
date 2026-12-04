// Admin dashboard service (server-side only). Storage, the interview service deps and the clock are
// injected, so everything here is unit-tested with in-memory repos.
//
// Scores: per-criterion 0-4 from the scorer; question percent and overall percent are computed in code
// (src/ai-screening/scoring.ts). Overrides never touch the original report: they are separate rows,
// applied on read (latest per criterion wins). Flags and integrity signals never change scores.
import {
  applyOverrides,
  computeOverallScore,
  computeQuestionScore,
  getTrack,
  isGeneratedQuestionId,
  listTracks,
  type Override,
  type Question,
  type QuestionScore,
} from "@/ai-screening";
import { buildFunnelSteps, percentile, progressInfo } from "@/lib/admin/format";
import type {
  CandidateDetail,
  CandidateListData,
  ConversationNotes,
  CriterionDetail,
  FlagItem,
  IntegrityItem,
  InterviewSummary,
  ListQuery,
  OverrideItem,
  OverviewData,
  QuestionDetail,
  QuestionSource,
  RangeKey,
  ReportState,
  TranscriptItem,
  TrendPoint,
  TurnLabel,
  TurnLatency,
  TurnWhy,
} from "@/lib/admin/types";
import { HttpError } from "@/server/http";
import type { TurnMeta } from "@/server/interview/brain-state";
import { CORE_QUESTIONS, INTRO_QUESTION_ID } from "@/server/interview/flow";
import { expireIdleInterviews, resolveQuestion, scoreAndStore, scoringTranscript, type ServiceDeps } from "@/server/interview/service";
import { toCsv } from "./csv";
import { MAX_EXPORT_ROWS, RECENT_LIMIT, type OverrideBody } from "./query";
import type { AdminInterviewRow, AdminRepo, AdminTurnRow, AdminUserRow, ListFilter, ListedInterview, OverrideRow, ReportRow } from "./repo";

export interface AdminDeps {
  admin: AdminRepo;
  /** Interview service deps: idle expiry and the existing scoring path. */
  interview: ServiceDeps;
  now?: () => Date;
}

export interface AdminActor {
  email: string;
}

const DAY = 86_400_000;
const nowOf = (deps: AdminDeps) => (deps.now ?? deps.interview.now ?? (() => new Date()))();
const iso = (d: Date | null) => (d ? d.toISOString() : null);

// ---------- Questions and scores ----------

function safeQuestion(interview: AdminInterviewRow, questionId: string): Question | null {
  try {
    return resolveQuestion(interview, questionId);
  } catch {
    return null;
  }
}

export function questionSource(interview: Pick<AdminInterviewRow, "trackId">, questionId: string, q: Question | null): QuestionSource {
  if (isGeneratedQuestionId(questionId)) return "tailored";
  if (interview.trackId === "resume" || q?.requiresResume) return "resume";
  return "bank";
}

const toOverride = (o: OverrideRow): Override => ({
  questionId: o.questionId,
  criterion: o.criterion,
  originalScore: o.originalScore,
  newScore: o.newScore,
  reason: o.reason,
  by: o.byEmail,
  at: o.createdAt.toISOString(),
});

export interface ScoredQuestion {
  question: Question;
  report: ReportRow;
  original: QuestionScore;
  current: QuestionScore;
}

/**
 * Original (scorer only) and current (with overrides) scores of an interview. Only `ok` reports count.
 * The original report is never modified.
 */
export function interviewScores(interview: AdminInterviewRow, reports: ReportRow[], overrides: OverrideRow[]) {
  const ov = overrides.filter((o) => o.interviewId === interview.id).map(toOverride);
  const scored: ScoredQuestion[] = [];
  for (const r of reports) {
    if (r.interviewId !== interview.id || r.status !== "ok" || !r.report) continue;
    const question = safeQuestion(interview, r.questionId);
    if (!question) continue;
    const original = computeQuestionScore(question.id, question.rubric, r.report.criteria);
    const current = computeQuestionScore(question.id, question.rubric, applyOverrides(question.id, r.report.criteria, ov));
    scored.push({ question, report: r, original, current });
  }
  return {
    scored,
    original: computeOverallScore(scored.map((s) => ({ score: s.original }))),
    current: computeOverallScore(scored.map((s) => ({ score: s.current }))),
  };
}

// ---------- Summaries ----------

function displayName(user: AdminUserRow): string {
  return user.name?.trim() || user.email.split("@")[0];
}

export function durationOf(i: Pick<AdminInterviewRow, "status" | "startedAt" | "finishedAt" | "lastActivityAt">): number | null {
  // Completed: until it finished. Abandoned or in progress: until the last real activity
  // (finishedAt of an abandoned interview is when the idle rule noticed, which would add idle time).
  const end = i.status === "completed" ? (i.finishedAt ?? i.lastActivityAt) : i.lastActivityAt;
  const ms = end.getTime() - i.startedAt.getTime();
  return ms >= 0 ? ms : null;
}

function progressOf(i: AdminInterviewRow) {
  const total = i.questionIds.length || CORE_QUESTIONS;
  const currentId = i.stage === "core" ? i.questionIds[i.currentIndex] : undefined;
  const round = currentId ? questionSource(i, currentId, safeQuestion(i, currentId)) : null;
  return progressInfo({ status: i.status, stage: i.stage, currentIndex: i.currentIndex, total, round });
}

export function summarize(row: ListedInterview, reports: ReportRow[], overrides: OverrideRow[]): InterviewSummary {
  const { interview: i, user } = row;
  const mine = reports.filter((r) => r.interviewId === i.id);
  const scores = interviewScores(i, mine, overrides);
  return {
    id: i.id,
    name: displayName(user),
    email: user.email,
    isDemo: i.isDemo || user.isDemo,
    trackId: i.trackId,
    trackTitle: getTrack(i.trackId)?.title ?? i.trackId,
    level: i.level,
    status: i.status,
    startedAt: i.startedAt.toISOString(),
    lastActivityAt: i.lastActivityAt.toISOString(),
    finishedAt: iso(i.finishedAt),
    durationMs: durationOf(i),
    progress: progressOf(i),
    overallPercent: scores.current.percent,
    integrityCount: row.integrityCount,
    flagCount: mine.reduce((n, r) => n + (r.status === "ok" ? (r.report?.flags.length ?? 0) : 0), 0),
    pendingScores: mine.filter((r) => r.status === "pending_retry" || r.status === "failed").length,
  };
}

async function summarizeRows(deps: AdminDeps, rows: ListedInterview[]): Promise<InterviewSummary[]> {
  const ids = rows.map((r) => r.interview.id);
  if (!ids.length) return [];
  const [reports, overrides] = await Promise.all([deps.admin.listReports(ids), deps.admin.listOverrides(ids)]);
  return rows.map((r) => summarize(r, reports, overrides));
}

const toFilter = (q: ListQuery, startedFrom: Date | null = null): ListFilter => ({
  q: q.q,
  status: q.status,
  trackId: q.track,
  level: q.level,
  includeDemo: q.includeSample,
  startedFrom,
  sort: q.sort,
  dir: q.dir,
});

// ---------- Overview ----------

const startOfUtcDay = (t: number) => Math.floor(t / DAY) * DAY;

/** Start of the range: 7d and 30d include today plus the previous 6 / 29 UTC days. */
export function rangeStart(range: RangeKey, now: Date): Date | null {
  if (range === "all") return null;
  const days = range === "7d" ? 7 : 30;
  return new Date(startOfUtcDay(now.getTime()) - (days - 1) * DAY);
}

/** Fill missing days with zeros, oldest first. */
export function fillTrend(rows: { date: string; visitors: number; started: number; completed: number }[], from: Date, now: Date): TrendPoint[] {
  const byDate = new Map(rows.map((r) => [r.date, r]));
  const out: TrendPoint[] = [];
  for (let t = startOfUtcDay(from.getTime()); t <= now.getTime(); t += DAY) {
    const date = new Date(t).toISOString().slice(0, 10);
    const r = byDate.get(date);
    out.push({ date, visitors: r?.visitors ?? 0, started: r?.started ?? 0, completed: r?.completed ?? 0 });
  }
  return out;
}

/** Longest daily trend shown for "all time". */
export const MAX_TREND_DAYS = 90;

export async function getOverview(deps: AdminDeps, range: RangeKey, includeSample: boolean): Promise<OverviewData> {
  await expireIdleInterviews(deps.interview);
  const now = nowOf(deps);
  const from = rangeStart(range, now);
  let trendFrom = from;
  if (!trendFrom) {
    const first = await deps.admin.firstActivity(includeSample);
    const floor = new Date(startOfUtcDay(now.getTime()) - (MAX_TREND_DAYS - 1) * DAY);
    trendFrom = first && first > floor ? new Date(startOfUtcDay(first.getTime())) : floor;
  }
  const [funnel, trendRows, hasSample, recent] = await Promise.all([
    deps.admin.funnel(from, includeSample),
    deps.admin.trend(trendFrom, includeSample),
    deps.admin.hasDemoData(),
    deps.admin.listInterviews(
      { q: "", status: null, trackId: null, level: null, includeDemo: includeSample, startedFrom: from, sort: "started", dir: "desc" },
      0,
      RECENT_LIMIT,
    ),
  ]);
  return {
    range,
    includeSample,
    hasSample,
    funnel,
    steps: buildFunnelSteps(funnel),
    trend: fillTrend(trendRows, trendFrom, now),
    recent: await summarizeRows(deps, recent.rows),
    asOf: now.toISOString(),
  };
}

// ---------- Candidates ----------

export function trackOptions() {
  return listTracks().map((t) => ({ id: t.id, title: t.title }));
}

export async function listCandidates(deps: AdminDeps, query: ListQuery): Promise<CandidateListData> {
  await expireIdleInterviews(deps.interview);
  const filter = toFilter(query);
  let page = query.page;
  let res = await deps.admin.listInterviews(filter, (page - 1) * query.pageSize, query.pageSize);
  const pageCount = Math.max(1, Math.ceil(res.total / query.pageSize));
  if (page > pageCount) {
    page = pageCount;
    res = await deps.admin.listInterviews(filter, (page - 1) * query.pageSize, query.pageSize);
  }
  const [rows, hasSample] = await Promise.all([summarizeRows(deps, res.rows), deps.admin.hasDemoData()]);
  return { rows, total: res.total, query: { ...query, page }, pageCount, tracks: trackOptions(), hasSample };
}

export const CSV_HEADER = [
  "name",
  "email",
  "track",
  "level",
  "status",
  "started_at",
  "last_activity_at",
  "duration_minutes",
  "progress",
  "overall_percent",
  "integrity_signals",
  "ai_flags",
  "sample",
];

export async function exportCandidatesCsv(deps: AdminDeps, actor: AdminActor, query: ListQuery): Promise<{ csv: string; rows: number }> {
  await expireIdleInterviews(deps.interview);
  const res = await deps.admin.listInterviews(toFilter(query), 0, MAX_EXPORT_ROWS);
  const rows = await summarizeRows(deps, res.rows);
  const csv = toCsv(
    CSV_HEADER,
    rows.map((r) => [
      r.name,
      r.email,
      r.trackTitle,
      r.level,
      r.status,
      r.startedAt,
      r.lastActivityAt,
      r.durationMs === null ? null : Math.round(r.durationMs / 60_000),
      r.progress.text,
      r.overallPercent,
      r.integrityCount,
      r.flagCount,
      r.isDemo,
    ]),
  );
  await deps.admin.insertAudit(
    {
      actorEmail: actor.email,
      action: "export_csv",
      target: "candidates",
      detail: {
        rows: rows.length,
        status: query.status,
        track: query.track,
        level: query.level,
        search: query.q ? true : false,
        sample: query.includeSample,
      },
    },
    nowOf(deps),
  );
  return { csv, rows: rows.length };
}

// ---------- Detail ----------

function turnLabel(t: AdminTurnRow): TurnLabel {
  if (t.questionId === null) return "closing";
  if (t.questionId === INTRO_QUESTION_ID && t.kind === "main") return "intro";
  switch (t.kind) {
    case "main":
      return "question";
    case "followup":
      return "follow-up";
    case "clarification":
      return "clarification";
    case "reask":
      return "re-ask";
  }
}

async function loadInterview(deps: AdminDeps, id: string) {
  const found = await deps.admin.getInterview(id);
  if (!found) throw new HttpError(404, "not_found", "Not found.");
  return found;
}

export async function getCandidateDetail(deps: AdminDeps, id: string): Promise<CandidateDetail | null> {
  await expireIdleInterviews(deps.interview);
  const found = await deps.admin.getInterview(id);
  if (!found) return null;
  const { interview: i, user } = found;
  const [turns, reports, overrides] = await Promise.all([
    deps.admin.listTurnsWithSignals(i.id),
    deps.admin.listReports([i.id]),
    deps.admin.listOverrides([i.id]),
  ]);

  const numberOf = new Map(i.questionIds.map((q, n) => [q, n + 1]));
  const reportOf = new Map(reports.map((r) => [r.questionId, r]));
  const scores = interviewScores(i, reports, overrides);
  const scoredOf = new Map(scores.scored.map((s) => [s.question.id, s]));

  // Newest first. Ties keep the repo order reversed, matching applyOverrides (the later row wins).
  const overrideItems: OverrideItem[] = overrides
    .map((o, k) => ({ o, k }))
    .sort((a, b) => b.o.createdAt.getTime() - a.o.createdAt.getTime() || b.k - a.k)
    .map(({ o }) => ({
      id: o.id,
      questionId: o.questionId,
      questionNumber: numberOf.get(o.questionId) ?? null,
      criterion: o.criterion,
      originalScore: o.originalScore,
      newScore: o.newScore,
      reason: o.reason,
      by: o.byEmail,
      at: o.createdAt.toISOString(),
    }));
  const latestOverride = (qid: string, criterion: string) =>
    overrideItems.find((o) => o.questionId === qid && o.criterion === criterion) ?? null;

  const askedIds = new Set(turns.map((t) => t.questionId));
  const questions: QuestionDetail[] = i.questionIds
    .filter((qid, n) => askedIds.has(qid) || reportOf.has(qid) || n <= i.currentIndex)
    .map((qid) => {
      const q = safeQuestion(i, qid);
      const r = reportOf.get(qid);
      const s = scoredOf.get(qid);
      const reportState: ReportState = r ? r.status : "not_scored";
      const scoreByName = new Map((r?.report?.criteria ?? []).map((c) => [c.criterion, c]));
      const criteria: CriterionDetail[] = (q?.rubric ?? []).map((rc) => {
        const c = scoreByName.get(rc.criterion);
        const ov = latestOverride(qid, rc.criterion);
        const scored = r?.status === "ok";
        return {
          criterion: rc.criterion,
          description: rc.description,
          weight: rc.weight,
          originalScore: scored ? (c?.score ?? 0) : null,
          score: scored ? (ov ? ov.newScore : (c?.score ?? 0)) : null,
          rationale: c?.rationale ?? "",
          evidence: c?.evidence ?? [],
          override: ov,
        };
      });
      return {
        id: qid,
        number: numberOf.get(qid) ?? 0,
        source: questionSource(i, qid, q),
        text: q?.text ?? "(This question is no longer in the bank.)",
        reportState,
        attempts: r?.attempts ?? 0,
        criteria,
        originalPercent: s?.original.percent ?? null,
        percent: s?.current.percent ?? null,
        strengths: r?.status === "ok" ? (r.report?.strengths ?? []) : [],
        gaps: r?.status === "ok" ? (r.report?.gaps ?? []) : [],
        model: r?.model ?? null,
        promptVersion: r?.promptVersion ?? null,
        promptHash: r?.promptHash ?? null,
      };
    });

  const evidenceOf = new Map(questions.map((q) => [q.id, q.criteria.flatMap((c) => c.evidence)]));
  const transcript: TranscriptItem[] = [];
  let lastPromptAt: Date | null = null;
  for (const t of turns) {
    const answerMs = t.role === "candidate" && lastPromptAt ? Math.max(0, t.createdAt.getTime() - lastPromptAt.getTime()) : null;
    if (t.role === "interviewer") lastPromptAt = t.createdAt;
    transcript.push({
      id: t.id,
      role: t.role,
      label: turnLabel(t),
      questionId: t.questionId,
      questionNumber: t.questionId ? (numberOf.get(t.questionId) ?? null) : null,
      text: t.text,
      at: t.createdAt.toISOString(),
      answerMs,
      highlights: t.role === "candidate" && t.questionId ? (evidenceOf.get(t.questionId) ?? []) : [],
      ...(t.role === "candidate" && t.signals?.inputMode === "voice" ? { inputMode: "voice" as const } : {}),
      ...(t.role === "interviewer" && t.meta ? whyAndLatency(t.meta) : {}),
    });
  }

  const integrity: IntegrityItem[] = turns.flatMap((t) =>
    (t.integrity ?? []).map((s) => ({
      turnId: t.id,
      questionNumber: t.questionId ? (numberOf.get(t.questionId) ?? null) : null,
      type: s.type,
      severity: s.severity,
      description: s.description,
      at: t.createdAt.toISOString(),
      counts: t.signals
        ? { focusLost: t.signals.focusLostCount, pastes: t.signals.pasteCount, pastedChars: t.signals.pastedChars }
        : null,
    })),
  );

  const flags: FlagItem[] = reports
    .filter((r) => r.status === "ok" && r.report)
    .flatMap((r) =>
      r.report!.flags.map((f) => ({
        questionId: r.questionId,
        questionNumber: numberOf.get(r.questionId) ?? 0,
        type: f.type,
        evidence: f.evidence,
        note: f.note,
      })),
    )
    .sort((a, b) => a.questionNumber - b.questionNumber);

  const models = [...new Set(reports.map((r) => r.model).filter((m): m is string => !!m))];
  const prompts = [
    ...new Map(
      reports
        .filter((r) => r.promptVersion && r.promptHash)
        .map((r) => [`${r.promptVersion}:${r.promptHash}`, { version: r.promptVersion!, hash: r.promptHash! }]),
    ).values(),
  ];

  return {
    id: i.id,
    userId: user.id,
    name: displayName(user),
    email: user.email,
    isDemo: i.isDemo || user.isDemo,
    consentAt: iso(user.consentAt),
    trackId: i.trackId,
    trackTitle: getTrack(i.trackId)?.title ?? i.trackId,
    level: i.level,
    status: i.status,
    startedAt: i.startedAt.toISOString(),
    finishedAt: iso(i.finishedAt),
    lastActivityAt: i.lastActivityAt.toISOString(),
    durationMs: durationOf(i),
    progress: progressOf(i),
    models,
    prompts,
    overall: { original: scores.original.percent, current: scores.current.percent, counted: scores.current.counted },
    questions,
    transcript,
    flags,
    integrity,
    overrides: overrideItems,
    profile: i.candidateProfile
      ? {
          stack: i.candidateProfile.stack,
          yearsExperience: i.candidateProfile.yearsExperience,
          projects: i.candidateProfile.projects,
          summary: i.candidateProfile.summary,
        }
      : null,
    resumeClaims: i.resumeClaims?.claims ?? [],
    memoryNotes: Object.entries(i.memoryNotes ?? {})
      .map(([questionId, note]) => ({ questionId, questionNumber: numberOf.get(questionId) ?? null, note }))
      .sort((a, b) => (a.questionNumber ?? 99) - (b.questionNumber ?? 99)),
    conversation: conversationNotes(i, transcript, numberOf),
  };
}

/** "Why this was asked" and the reply's latency, from an interviewer turn's metadata. */
function whyAndLatency(meta: TurnMeta): { why?: TurnWhy; latency?: TurnLatency } {
  const out: { why?: TurnWhy; latency?: TurnLatency } = {};
  if (meta.decision) {
    out.why = { decision: String(meta.decision), reason: meta.reason ?? null, quality: meta.quality ?? null, source: meta.source ?? null };
  }
  const c = meta.client;
  const first = meta.server?.firstSentenceMs ?? null;
  if (c || first !== null) {
    out.latency = {
      firstSentenceMs: first,
      endDetectMs: c?.endDetectMs ?? null,
      endToReplyStartMs: c?.endToReplyStartMs ?? null,
      endToReplyEndMs: c?.endToReplyEndMs ?? null,
      fallbacks: c?.fallbacks ?? 0,
    };
  }
  return out;
}

/** The advisory panel: the brain's own notes and the latency summary. Never read by scoring. */
function conversationNotes(i: AdminInterviewRow, transcript: TranscriptItem[], numberOf: Map<string, number>): ConversationNotes {
  const state = i.brainState;
  const lat = transcript.flatMap((t) => (t.latency ? [t.latency] : []));
  const firsts = lat.flatMap((l) => (l.firstSentenceMs !== null ? [l.firstSentenceMs] : []));
  const starts = lat.flatMap((l) => (l.endToReplyStartMs !== null ? [l.endToReplyStartMs] : []));
  return {
    difficulty: state?.difficulty ?? 0,
    notes: (state?.notes ?? []).map((n) => ({
      kind: n.kind,
      questionNumber: n.questionId ? (numberOf.get(n.questionId) ?? null) : null,
      note: n.note,
      at: n.at,
    })),
    latency: lat.length
      ? {
          replies: lat.length,
          firstSentenceP50: percentile(firsts, 50),
          firstSentenceP90: percentile(firsts, 90),
          endToReplyStartP50: percentile(starts, 50),
          endToReplyStartP90: percentile(starts, 90),
        }
      : null,
  };
}

/** Opening a candidate's record, from the page or the API, is written to the audit log. */
export async function viewCandidate(deps: AdminDeps, actor: AdminActor, interviewId: string): Promise<CandidateDetail | null> {
  const detail = await getCandidateDetail(deps, interviewId);
  if (detail) await deps.admin.insertAudit({ actorEmail: actor.email, action: "view_candidate", target: interviewId }, nowOf(deps));
  return detail;
}

// ---------- Actions (each writes an audit row) ----------

export async function overrideCriterion(
  deps: AdminDeps,
  actor: AdminActor,
  interviewId: string,
  body: OverrideBody,
): Promise<{ override: OverrideItem; overall: { original: number | null; current: number | null } }> {
  const { interview } = await loadInterview(deps, interviewId);
  if (!interview.questionIds.includes(body.questionId)) {
    throw new HttpError(422, "invalid_input", "That question is not part of this interview.");
  }
  const question = safeQuestion(interview, body.questionId);
  const rubric = question?.rubric.find((r) => r.criterion === body.criterion);
  if (!question || !rubric) throw new HttpError(422, "invalid_input", "That criterion is not in this question's rubric.");
  const [report] = (await deps.admin.listReports([interviewId])).filter((r) => r.questionId === body.questionId);
  if (!report || report.status !== "ok" || !report.report) {
    throw new HttpError(409, "not_scored", "This question has no score yet.", "Retry scoring first, then override.");
  }
  const originalScore = report.report.criteria.find((c) => c.criterion === body.criterion)?.score ?? 0;
  const now = nowOf(deps);
  const row = await deps.admin.insertOverride(
    {
      interviewId,
      questionId: body.questionId,
      criterion: body.criterion,
      originalScore,
      newScore: body.newScore,
      reason: body.reason,
      byEmail: actor.email,
    },
    {
      actorEmail: actor.email,
      action: "override",
      target: interviewId,
      detail: { questionId: body.questionId, criterion: body.criterion, from: originalScore, to: body.newScore },
    },
    now,
  );
  const scores = interviewScores(interview, await deps.admin.listReports([interviewId]), await deps.admin.listOverrides([interviewId]));
  return {
    override: {
      id: row.id,
      questionId: row.questionId,
      questionNumber: interview.questionIds.indexOf(row.questionId) + 1,
      criterion: row.criterion,
      originalScore: row.originalScore,
      newScore: row.newScore,
      reason: row.reason,
      by: row.byEmail,
      at: row.createdAt.toISOString(),
    },
    overall: { original: scores.original.percent, current: scores.current.percent },
  };
}

/** Manual retry for a question whose scoring is pending_retry or failed. Uses the existing scoring path. */
export async function retryScoring(
  deps: AdminDeps,
  actor: AdminActor,
  interviewId: string,
  questionId: string,
): Promise<{ status: ReportState }> {
  const { interview } = await loadInterview(deps, interviewId);
  if (!interview.questionIds.includes(questionId)) {
    throw new HttpError(422, "invalid_input", "That question is not part of this interview.");
  }
  const [report] = (await deps.admin.listReports([interviewId])).filter((r) => r.questionId === questionId);
  if (!report || (report.status !== "pending_retry" && report.status !== "failed")) {
    throw new HttpError(409, "not_pending", "This question is not waiting for a score.");
  }
  const question = safeQuestion(interview, questionId);
  if (!question) throw new HttpError(409, "unknown_question", "This question can no longer be scored.");
  const turns = (await deps.interview.repo.listTurns(interviewId)).filter((t) => t.questionId === questionId);
  const status = await scoreAndStore(deps.interview, interviewId, question, scoringTranscript(question, turns), report.attempts, 1);
  await deps.admin.insertAudit(
    { actorEmail: actor.email, action: "retry_scoring", target: interviewId, detail: { questionId, result: status } },
    nowOf(deps),
  );
  return { status };
}

// ---------- One candidate's data ----------

/** Bump when the shape of the export changes. */
export const CANDIDATE_EXPORT_FORMAT = 1;

/** Everything stored about one person, grouped by interview. Admin only; audited. */
export async function exportCandidateData(deps: AdminDeps, actor: AdminActor, userId: string) {
  const data = await deps.admin.getCandidateData(userId);
  if (!data) throw new HttpError(404, "not_found", "Not found.");
  const now = nowOf(deps);
  const of = <T extends { interviewId: string }>(rows: T[], id: string) => rows.filter((r) => r.interviewId === id);
  const out = {
    format: CANDIDATE_EXPORT_FORMAT,
    exportedAt: now.toISOString(),
    notes: ["Audio is never stored.", "Anonymous visit counts are not linked to a person and are not included."],
    candidate: data.user,
    interviews: data.interviews.map((i) => ({
      ...i,
      turns: of(data.turns, i.id),
      reports: of(data.reports, i.id),
      overrides: of(data.overrides, i.id),
      unfinishedAnswerParts: of(data.answerParts, i.id),
    })),
  };
  await deps.admin.insertAudit({ actorEmail: actor.email, action: "export_candidate", target: userId, detail: { interviews: data.interviews.length } }, now);
  return out;
}

/** Remove one person completely, after the admin typed their email. Only ids stay in the audit log. */
export async function deleteCandidateData(deps: AdminDeps, actor: AdminActor, userId: string, confirmEmail: string): Promise<{ interviews: number }> {
  const data = await deps.admin.getCandidateData(userId);
  if (!data) throw new HttpError(404, "not_found", "Not found.");
  if (confirmEmail.trim().toLowerCase() !== data.user.email.toLowerCase()) {
    throw new HttpError(422, "confirm_mismatch", "The email does not match this candidate.");
  }
  const res = await deps.admin.deleteCandidateData(
    userId,
    (counts) => ({ actorEmail: actor.email, action: "delete_candidate_data", target: userId, detail: { interviews: counts.interviews, sample: data.user.isDemo } }),
    nowOf(deps),
  );
  if (!res) throw new HttpError(404, "not_found", "Not found.");
  return res;
}

/** Hard delete of one interview after the admin typed the candidate's email. */
export async function deleteCandidate(
  deps: AdminDeps,
  actor: AdminActor,
  interviewId: string,
  confirmEmail: string,
): Promise<{ deletedUser: boolean }> {
  const { user, interview } = await loadInterview(deps, interviewId);
  if (confirmEmail.trim().toLowerCase() !== user.email.toLowerCase()) {
    throw new HttpError(422, "confirm_mismatch", "The email does not match this candidate.");
  }
  const res = await deps.admin.deleteInterview(
    interviewId,
    // Only ids in the audit row: the candidate's personal data is gone after this.
    { actorEmail: actor.email, action: "delete_candidate", target: interviewId, detail: { sample: interview.isDemo } },
    nowOf(deps),
  );
  if (!res) throw new HttpError(404, "not_found", "Not found.");
  return res;
}
