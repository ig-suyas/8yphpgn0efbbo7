// Storage interface for the interview flow. Implemented by Drizzle (src/server/db/repo.ts)
// and by an in-memory repo for tests (./memory-repo.ts).
import type { CandidateProfile, Level, Question, QuestionReport } from "@/ai-screening";
import type { IntegritySignal, RawSignals } from "@/lib/integrity";
import type { InterviewStage, InterviewStatus, ReportStatus, ResumeClaimsData, TurnKind, TurnRole } from "@/server/db/schema";

export type { InterviewStage, InterviewStatus, ReportStatus, ResumeClaimsData, TurnKind, TurnRole };

export interface InterviewRecord {
  id: string;
  userId: string;
  trackId: string;
  level: Level;
  status: InterviewStatus;
  stage: InterviewStage;
  /** Core question ids in asking order. Empty during the intro. */
  questionIds: string[];
  currentIndex: number;
  followupsUsed: number;
  resumeClaims: ResumeClaimsData | null;
  candidateProfile: CandidateProfile | null;
  generatedQuestions: Question[] | null;
  /** questionId -> hidden memory note. */
  memoryNotes: Record<string, string>;
  startedAt: Date;
  finishedAt: Date | null;
  lastActivityAt: Date;
}

/**
 * A turn as the interview flow and scoring see it. Deliberately has NO integrity signal fields:
 * signals are written with `insertCandidateTurn(..., integrity)` and read only by `listTurnSignals`
 * (admin), so scoring can never receive them.
 */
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

export type NewInterview = Omit<
  InterviewRecord,
  "startedAt" | "finishedAt" | "lastActivityAt" | "status" | "stage" | "candidateProfile" | "generatedQuestions" | "memoryNotes"
> & {
  status: "in_progress";
  stage: "intro";
};

/** Admin-only integrity data stored with a candidate turn. */
export interface TurnIntegrityWrite {
  signals: RawSignals | null;
  integrity: IntegritySignal[];
}

export interface TurnSignalsRecord extends TurnIntegrityWrite {
  turnId: string;
  questionId: string | null;
}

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
  stage?: InterviewStage;
  questionIds?: string[];
  candidateProfile?: CandidateProfile | null;
  generatedQuestions?: Question[] | null;
  resumeClaims?: ResumeClaimsData | null;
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
  /** The user's in_progress interview, if any. */
  findActiveInterview(userId: string): Promise<InterviewRecord | null>;
  getInterview(id: string): Promise<InterviewRecord | null>;
  /** Insert the interview and its first interviewer turn atomically. Throws ActiveInterviewExistsError on conflict. */
  createInterview(interview: NewInterview, firstTurn: NewTurn, now: Date): Promise<InterviewRecord>;
  /** All turns of an interview in insertion order. */
  listTurns(interviewId: string): Promise<TurnRecord[]>;
  findTurnByKey(interviewId: string, idempotencyKey: string): Promise<TurnRecord | null>;
  /** The interviewer turn that replies to a candidate turn. */
  findReply(candidateTurnId: string): Promise<TurnRecord | null>;
  /**
   * Insert a candidate turn (with optional admin-only integrity data).
   * Returns null when the idempotency key is already used in this interview.
   */
  insertCandidateTurn(turn: NewTurn, now: Date, integrity?: TurnIntegrityWrite): Promise<TurnRecord | null>;
  /**
   * Atomically: update the interview if it is still in the `expected` state, and insert the reply.
   * Returns null (and changes nothing) when the state moved on or the candidate turn already has a reply.
   */
  commitReply(args: {
    interviewId: string;
    expected: Pick<InterviewRecord, "status" | "stage" | "currentIndex" | "followupsUsed">;
    update: StateUpdate;
    reply: NewTurn;
    now: Date;
  }): Promise<{ interview: InterviewRecord; reply: TurnRecord } | null>;
  /** Change status if it is currently one of `from`. Returns the updated row or null. */
  setStatus(id: string, from: InterviewStatus[], to: InterviewStatus, now: Date): Promise<InterviewRecord | null>;
  /**
   * Mark in_progress interviews whose last activity is before `cutoff` as abandoned (lazy idle rule).
   * For admin queries. Returns how many changed.
   */
  abandonIdle(cutoff: Date, now: Date): Promise<number>;
  /** Store the hidden memory note for one finished question (merges into memory_notes). */
  setMemoryNote(interviewId: string, questionId: string, note: string): Promise<void>;
  /** Keep-alive: bump lastActivityAt of an in_progress interview. */
  touch(id: string, now: Date): Promise<void>;
  /** ADMIN-ONLY: integrity data of an interview's candidate turns. Never used by the flow or scoring. */
  listTurnSignals(interviewId: string): Promise<TurnSignalsRecord[]>;
  /** Insert or update the report for one question. Never overwrites an `ok` report. */
  upsertReport(report: ReportWrite, now: Date): Promise<void>;
  getReportStatus(interviewId: string, questionId: string): Promise<{ status: ReportStatus; attempts: number } | null>;
  /** Reports waiting for a retry, across the user's interviews, oldest first. */
  listPendingReports(userId: string, limit: number): Promise<PendingReport[]>;
}
