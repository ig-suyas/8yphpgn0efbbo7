// Storage interface for the interview flow. Implemented by Drizzle (src/server/db/repo.ts)
// and by an in-memory repo for tests (./memory-repo.ts).
import type { Level, QuestionReport } from "@/ai-screening";
import type { InterviewStatus, ReportStatus, ResumeClaimsData, TurnKind, TurnRole } from "@/server/db/schema";

export type { InterviewStatus, ReportStatus, ResumeClaimsData, TurnKind, TurnRole };

export interface InterviewRecord {
  id: string;
  userId: string;
  trackId: string;
  level: Level;
  status: InterviewStatus;
  questionIds: string[];
  currentIndex: number;
  followupsUsed: number;
  resumeClaims: ResumeClaimsData | null;
  startedAt: Date;
  finishedAt: Date | null;
  lastActivityAt: Date;
}

export interface TurnRecord {
  id: string;
  seq: number;
  interviewId: string;
  questionId: string | null;
  role: TurnRole;
  kind: TurnKind;
  text: string;
  idempotencyKey: string | null;
  replyToTurnId: string | null;
  createdAt: Date;
}

export type NewTurn = Omit<TurnRecord, "id" | "seq" | "createdAt">;

export type NewInterview = Omit<InterviewRecord, "startedAt" | "finishedAt" | "lastActivityAt" | "status"> & {
  status: "in_progress";
};

export interface ReportWrite {
  interviewId: string;
  questionId: string;
  status: ReportStatus;
  report: QuestionReport | null;
  overallPercent: number | null;
  model: string | null;
  promptVersion: string | null;
  promptHash: string | null;
  promptTokens: number;
  completionTokens: number;
  attempts: number;
}

export interface PendingReport {
  interviewId: string;
  questionId: string;
  attempts: number;
}

export interface StateUpdate {
  status?: InterviewStatus;
  currentIndex?: number;
  followupsUsed?: number;
  finishedAt?: Date | null;
}

export class ActiveInterviewExistsError extends Error {
  constructor() {
    super("An active interview already exists for this user");
    this.name = "ActiveInterviewExistsError";
  }
}

export interface InterviewRepo {
  /** The user's in_progress or paused interview, if any. */
  findActiveInterview(userId: string): Promise<InterviewRecord | null>;
  getInterview(id: string): Promise<InterviewRecord | null>;
  /** Insert the interview and its first interviewer turn atomically. Throws ActiveInterviewExistsError on conflict. */
  createInterview(interview: NewInterview, firstTurn: NewTurn, now: Date): Promise<InterviewRecord>;
  /** All turns of an interview in insertion order. */
  listTurns(interviewId: string): Promise<TurnRecord[]>;
  findTurnByKey(interviewId: string, idempotencyKey: string): Promise<TurnRecord | null>;
  /** The interviewer turn that replies to a candidate turn. */
  findReply(candidateTurnId: string): Promise<TurnRecord | null>;
  /** Insert a candidate turn. Returns null when the idempotency key is already used in this interview. */
  insertCandidateTurn(turn: NewTurn, now: Date): Promise<TurnRecord | null>;
  /**
   * Atomically: update the interview if it is still in the `expected` state, and insert the reply.
   * Returns null (and changes nothing) when the state moved on or the candidate turn already has a reply.
   */
  commitReply(args: {
    interviewId: string;
    expected: Pick<InterviewRecord, "status" | "currentIndex" | "followupsUsed">;
    update: StateUpdate;
    reply: NewTurn;
    now: Date;
  }): Promise<{ interview: InterviewRecord; reply: TurnRecord } | null>;
  /** Change status if it is currently one of `from`. Returns the updated row or null. */
  setStatus(id: string, from: InterviewStatus[], to: InterviewStatus, now: Date): Promise<InterviewRecord | null>;
  /** Insert or update the report for one question. Never overwrites an `ok` report. */
  upsertReport(report: ReportWrite, now: Date): Promise<void>;
  getReportStatus(interviewId: string, questionId: string): Promise<{ status: ReportStatus; attempts: number } | null>;
  /** Reports waiting for a retry, across the user's interviews, oldest first. */
  listPendingReports(userId: string, limit: number): Promise<PendingReport[]>;
}
