// In-memory InterviewRepo for unit tests. Mirrors the database constraints the flow relies on:
// one active interview per user, unique idempotency key per interview, one reply per candidate turn.
import { randomUUID } from "node:crypto";
import type { TurnMeta } from "./brain-state";
import {
  ActiveInterviewExistsError,
  type InterviewRecord,
  type InterviewRepo,
  type NewInterview,
  type NewTurn,
  type PendingReport,
  type PlanWrite,
  type TurnMetaRecord,
  type ReportWrite,
  type TurnIntegrityWrite,
  type TurnRecord,
  type TurnSignalsRecord,
} from "./repo";

interface StoredReport extends ReportWrite {
  updatedAt: Date;
}

export class MemoryInterviewRepo implements InterviewRepo {
  readonly interviews = new Map<string, InterviewRecord>();
  readonly turns: TurnRecord[] = [];
  readonly reports = new Map<string, StoredReport>();
  /** turnId -> admin-only integrity data, kept apart from turns like the separate DB columns. */
  readonly signals = new Map<string, TurnIntegrityWrite>();
  /** turnId -> admin-only metadata (interviewer turns). */
  readonly meta = new Map<string, TurnMeta>();
  /** `${interviewId}|${answerKey}` -> part -> {text, at}. */
  readonly parts = new Map<string, Map<number, { text: string; at: Date }>>();
  private seq = 0;

  async findActiveInterview(userId: string) {
    const found = [...this.interviews.values()].find(
      (i) => i.userId === userId && i.status === "in_progress",
    );
    return found ? { ...found } : null;
  }

  async getInterview(id: string) {
    const i = this.interviews.get(id);
    return i ? { ...i } : null;
  }

  async createInterview(interview: NewInterview, firstTurn: NewTurn, now: Date) {
    if (await this.findActiveInterview(interview.userId)) throw new ActiveInterviewExistsError();
    const record: InterviewRecord = {
      ...interview,
      candidateProfile: null,
      generatedQuestions: null,
      memoryNotes: {},
      brainState: null,
      startedAt: now,
      finishedAt: null,
      lastActivityAt: now,
    };
    this.interviews.set(record.id, record);
    this.pushTurn(firstTurn, now);
    return { ...record };
  }

  async listTurns(interviewId: string) {
    return this.turns.filter((t) => t.interviewId === interviewId).map((t) => ({ ...t }));
  }

  async findTurnByKey(interviewId: string, key: string) {
    const t = this.turns.find((x) => x.interviewId === interviewId && x.idempotencyKey === key);
    return t ? { ...t } : null;
  }

  async findReply(candidateTurnId: string) {
    const t = this.turns.find((x) => x.replyToTurnId === candidateTurnId);
    return t ? { ...t } : null;
  }

  async insertCandidateTurn(turn: NewTurn, now: Date, integrity?: TurnIntegrityWrite) {
    if (turn.idempotencyKey && this.turns.some((t) => t.interviewId === turn.interviewId && t.idempotencyKey === turn.idempotencyKey)) {
      return null;
    }
    const record = this.pushTurn(turn, now);
    if (integrity) this.signals.set(record.id, structuredClone(integrity));
    const i = this.interviews.get(turn.interviewId);
    if (i) i.lastActivityAt = now;
    return { ...record };
  }

  async commitReply(args: Parameters<InterviewRepo["commitReply"]>[0]) {
    const i = this.interviews.get(args.interviewId);
    if (!i) return null;
    const { expected } = args;
    if (
      i.status !== expected.status ||
      i.stage !== expected.stage ||
      i.currentIndex !== expected.currentIndex ||
      i.followupsUsed !== expected.followupsUsed
    ) {
      return null;
    }
    if (args.reply.replyToTurnId && this.turns.some((t) => t.replyToTurnId === args.reply.replyToTurnId)) return null;
    Object.assign(i, args.update, { lastActivityAt: args.now });
    const reply = this.pushTurn(args.reply, args.now);
    return { interview: { ...i }, reply: { ...reply } };
  }

  async setStatus(id: string, from: InterviewRecord["status"][], to: InterviewRecord["status"], now: Date) {
    const i = this.interviews.get(id);
    if (!i || !from.includes(i.status)) return null;
    i.status = to;
    // Keep lastActivityAt as the real last activity; record when it ended.
    if (to !== "in_progress") i.finishedAt = now;
    return { ...i };
  }

  async abandonIdle(cutoff: Date, now: Date) {
    let n = 0;
    for (const i of this.interviews.values()) {
      if (i.status === "in_progress" && i.lastActivityAt.getTime() < cutoff.getTime()) {
        i.status = "abandoned";
        i.finishedAt = now;
        n += 1;
      }
    }
    return n;
  }

  async touch(id: string, now: Date) {
    const i = this.interviews.get(id);
    if (i?.status === "in_progress") i.lastActivityAt = now;
  }

  async setMemoryNote(interviewId: string, questionId: string, note: string) {
    const i = this.interviews.get(interviewId);
    if (i) i.memoryNotes = { ...i.memoryNotes, [questionId]: note };
  }

  async listTurnSignals(interviewId: string): Promise<TurnSignalsRecord[]> {
    return this.turns
      .filter((t) => t.interviewId === interviewId && this.signals.has(t.id))
      .map((t) => ({ turnId: t.id, questionId: t.questionId, ...structuredClone(this.signals.get(t.id)!) }));
  }

  async upsertReport(report: ReportWrite, now: Date) {
    const key = `${report.interviewId}|${report.questionId}`;
    const existing = this.reports.get(key);
    if (existing?.status === "ok") return;
    this.reports.set(key, { ...report, updatedAt: now });
  }

  async getReportStatus(interviewId: string, questionId: string) {
    const r = this.reports.get(`${interviewId}|${questionId}`);
    return r ? { status: r.status, attempts: r.attempts } : null;
  }

  async listPendingReports(userId: string, limit: number): Promise<PendingReport[]> {
    return [...this.reports.values()]
      .filter((r) => r.status === "pending_retry" && this.interviews.get(r.interviewId)?.userId === userId)
      .sort((a, b) => a.updatedAt.getTime() - b.updatedAt.getTime())
      .slice(0, limit)
      .map((r) => ({ interviewId: r.interviewId, questionId: r.questionId, attempts: r.attempts }));
  }

  async setPlan(interviewId: string, plan: PlanWrite) {
    const i = this.interviews.get(interviewId);
    if (!i || i.stage !== "intro" || i.status !== "in_progress" || i.questionIds.length > 0) return false;
    Object.assign(i, structuredClone(plan));
    return true;
  }

  async mergeTurnMeta(turnId: string, patch: TurnMeta) {
    const t = this.turns.find((x) => x.id === turnId);
    if (!t || t.role !== "interviewer") return;
    this.meta.set(turnId, { ...(this.meta.get(turnId) ?? {}), ...structuredClone(patch) });
  }

  async listTurnMeta(interviewId: string): Promise<TurnMetaRecord[]> {
    return this.turns
      .filter((t) => t.interviewId === interviewId && this.meta.has(t.id))
      .map((t) => ({ turnId: t.id, meta: structuredClone(this.meta.get(t.id)!) }));
  }

  async putAnswerPart(interviewId: string, answerKey: string, part: number, text: string, now: Date) {
    const k = `${interviewId}|${answerKey}`;
    const m = this.parts.get(k) ?? new Map();
    m.set(part, { text, at: now });
    this.parts.set(k, m);
  }

  async listAnswerParts(interviewId: string, answerKey: string) {
    const m = this.parts.get(`${interviewId}|${answerKey}`);
    return m ? [...m.entries()].sort((a, b) => a[0] - b[0]).map(([part, v]) => ({ part, text: v.text })) : [];
  }

  async deleteAnswerParts(interviewId: string, answerKey: string) {
    this.parts.delete(`${interviewId}|${answerKey}`);
  }

  async deleteStaleAnswerParts(before: Date) {
    let n = 0;
    for (const [k, m] of this.parts) {
      for (const [p, v] of m) {
        if (v.at.getTime() < before.getTime()) {
          m.delete(p);
          n += 1;
        }
      }
      if (!m.size) this.parts.delete(k);
    }
    return n;
  }

  private pushTurn(turn: NewTurn, now: Date): TurnRecord {
    const { meta, ...rest } = turn;
    const record: TurnRecord = { ...rest, id: randomUUID(), seq: ++this.seq, createdAt: new Date(now.getTime() + this.seq) };
    this.turns.push(record);
    if (meta && record.role === "interviewer") this.meta.set(record.id, structuredClone(meta));
    return record;
  }
}
