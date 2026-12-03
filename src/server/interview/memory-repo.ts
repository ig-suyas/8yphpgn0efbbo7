// In-memory InterviewRepo for unit tests. Mirrors the database constraints the flow relies on:
// one active interview per user, unique idempotency key per interview, one reply per candidate turn.
import { randomUUID } from "node:crypto";
import {
  ActiveInterviewExistsError,
  type InterviewRecord,
  type InterviewRepo,
  type NewInterview,
  type NewTurn,
  type PendingReport,
  type ReportWrite,
  type TurnRecord,
} from "./repo";

interface StoredReport extends ReportWrite {
  updatedAt: Date;
}

export class MemoryInterviewRepo implements InterviewRepo {
  readonly interviews = new Map<string, InterviewRecord>();
  readonly turns: TurnRecord[] = [];
  readonly reports = new Map<string, StoredReport>();
  private seq = 0;

  async findActiveInterview(userId: string) {
    const found = [...this.interviews.values()].find(
      (i) => i.userId === userId && (i.status === "in_progress" || i.status === "paused"),
    );
    return found ? { ...found } : null;
  }

  async getInterview(id: string) {
    const i = this.interviews.get(id);
    return i ? { ...i } : null;
  }

  async createInterview(interview: NewInterview, firstTurn: NewTurn, now: Date) {
    if (await this.findActiveInterview(interview.userId)) throw new ActiveInterviewExistsError();
    const record: InterviewRecord = { ...interview, startedAt: now, finishedAt: null, lastActivityAt: now };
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

  async insertCandidateTurn(turn: NewTurn, now: Date) {
    if (turn.idempotencyKey && this.turns.some((t) => t.interviewId === turn.interviewId && t.idempotencyKey === turn.idempotencyKey)) {
      return null;
    }
    const record = this.pushTurn(turn, now);
    const i = this.interviews.get(turn.interviewId);
    if (i) i.lastActivityAt = now;
    return { ...record };
  }

  async commitReply(args: Parameters<InterviewRepo["commitReply"]>[0]) {
    const i = this.interviews.get(args.interviewId);
    if (!i) return null;
    const { expected } = args;
    if (i.status !== expected.status || i.currentIndex !== expected.currentIndex || i.followupsUsed !== expected.followupsUsed) {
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
    i.lastActivityAt = now;
    return { ...i };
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

  private pushTurn(turn: NewTurn, now: Date): TurnRecord {
    const record: TurnRecord = { ...turn, id: randomUUID(), seq: ++this.seq, createdAt: new Date(now.getTime() + this.seq) };
    this.turns.push(record);
    return record;
  }
}
