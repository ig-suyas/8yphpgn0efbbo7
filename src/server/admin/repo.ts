// Storage interface for the admin dashboard. Drizzle implementation in ./drizzle-repo.ts, in-memory
// implementation for tests in ./memory-repo.ts. ADMIN-ONLY: this is the one place that reads
// integrity signals together with reports.
import type { QuestionReport } from "@/ai-screening";
import type { IntegritySignal, RawSignals } from "@/lib/integrity";
import type { FunnelCounts, InterviewStatusKey, LevelKey, SortDir, SortKey } from "@/lib/admin/types";
import type { AdminAuditAction, ReportStatus } from "@/server/db/schema";
import type { TurnMeta } from "@/server/interview/brain-state";
import type { InterviewRecord, TurnRecord } from "@/server/interview/repo";

export interface AdminUserRow {
  id: string;
  email: string;
  name: string | null;
  image: string | null;
  consentAt: Date | null;
  isDemo: boolean;
}

export interface AdminInterviewRow extends InterviewRecord {
  isDemo: boolean;
}

export interface AdminTurnRow extends TurnRecord {
  signals: RawSignals | null;
  integrity: IntegritySignal[] | null;
  /** Interviewer turns: why it was asked and how long it took (phase 8b). */
  meta: TurnMeta | null;
}

export interface ReportRow {
  interviewId: string;
  questionId: string;
  status: ReportStatus;
  report: QuestionReport | null;
  overallPercent: number | null;
  model: string | null;
  promptVersion: string | null;
  promptHash: string | null;
  attempts: number;
}

export interface OverrideRow {
  id: string;
  interviewId: string;
  questionId: string;
  criterion: string;
  originalScore: number;
  newScore: number;
  reason: string;
  byEmail: string;
  createdAt: Date;
}

export interface AuditWrite {
  actorEmail: string;
  action: AdminAuditAction;
  target: string;
  detail?: Record<string, string | number | boolean | null>;
}

/** Everything stored about one person, for the export. Rows are as stored, including admin-only columns. */
export interface CandidateData {
  user: AdminUserRow & { firstLoginAt: Date; lastLoginAt: Date };
  interviews: AdminInterviewRow[];
  turns: AdminTurnRow[];
  reports: Array<ReportRow & Record<string, unknown>>;
  overrides: OverrideRow[];
  /** Speech-to-text of answers that were never finished (normally empty). */
  answerParts: { interviewId: string; answerKey: string; part: number; text: string; createdAt: Date }[];
}

export interface AuditRow extends AuditWrite {
  id: string;
  createdAt: Date;
}

export interface ListFilter {
  q: string;
  status: InterviewStatusKey | null;
  trackId: string | null;
  level: LevelKey | null;
  includeDemo: boolean;
  /** Only interviews started at or after this time. */
  startedFrom: Date | null;
  sort: SortKey;
  dir: SortDir;
}

export interface ListedInterview {
  interview: AdminInterviewRow;
  user: AdminUserRow;
  /** Number of derived integrity signals across the interview's answers. */
  integrityCount: number;
}

export interface TrendRow {
  date: string;
  visitors: number;
  started: number;
  completed: number;
}

export interface AdminRepo {
  /** Funnel counts. `from` null = all time. */
  funnel(from: Date | null, includeDemo: boolean): Promise<FunnelCounts>;
  /** Per-day counts (UTC days) from `from` (inclusive); days without data may be missing. */
  trend(from: Date, includeDemo: boolean): Promise<TrendRow[]>;
  /** Earliest visit or interview time, for the all-time trend. */
  firstActivity(includeDemo: boolean): Promise<Date | null>;
  hasDemoData(): Promise<boolean>;
  /** Stable order: the chosen sort, then id. */
  listInterviews(filter: ListFilter, offset: number, limit: number): Promise<{ rows: ListedInterview[]; total: number }>;
  getInterview(id: string): Promise<{ interview: AdminInterviewRow; user: AdminUserRow } | null>;
  /** All turns of an interview with the admin-only signal columns, in order. */
  listTurnsWithSignals(interviewId: string): Promise<AdminTurnRow[]>;
  listReports(interviewIds: string[]): Promise<ReportRow[]>;
  listOverrides(interviewIds: string[]): Promise<OverrideRow[]>;
  /** Insert an override and its audit row atomically. */
  insertOverride(o: Omit<OverrideRow, "id" | "createdAt">, audit: AuditWrite, now: Date): Promise<OverrideRow>;
  /**
   * Hard-delete an interview (turns, reports and overrides go with it) and the user row when no other
   * interview references it, plus write the audit row, atomically. Null when the interview is gone.
   */
  deleteInterview(interviewId: string, audit: AuditWrite, now: Date): Promise<{ deletedUser: boolean } | null>;
  insertAudit(audit: AuditWrite, now: Date): Promise<void>;
  /** All data of one user; null when there is no such user. */
  getCandidateData(userId: string): Promise<CandidateData | null>;
  /**
   * Hard-delete the user and every interview of theirs (turns with their signals, reports, overrides
   * and unfinished answer pieces cascade), plus write the audit row, atomically. Null when unknown.
   */
  deleteCandidateData(userId: string, audit: (counts: { interviews: number }) => AuditWrite, now: Date): Promise<{ interviews: number } | null>;
}
