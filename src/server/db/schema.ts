// Database schema (Drizzle, Postgres on Supabase). Server-side only.
// Every table has Row Level Security enabled with no policies: the app connects as the
// table owner through the transaction pooler, and Supabase's public API roles get nothing.
import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";

const tz = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

export const INTERVIEW_STATUSES = ["in_progress", "paused", "completed", "abandoned"] as const;
export const TURN_ROLES = ["interviewer", "candidate"] as const;
export const TURN_KINDS = ["main", "followup", "clarification", "reask"] as const;
export const REPORT_STATUSES = ["ok", "pending_retry", "failed"] as const;
export const LEVELS = ["intern", "junior", "mid", "senior"] as const;

export type InterviewStatus = (typeof INTERVIEW_STATUSES)[number];
export type TurnRole = (typeof TURN_ROLES)[number];
export type TurnKind = (typeof TURN_KINDS)[number];
export type ReportStatus = (typeof REPORT_STATUSES)[number];

const inList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));

export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull(),
    name: text("name"),
    image: text("image"),
    firstLoginAt: tz("first_login_at").notNull().defaultNow(),
    lastLoginAt: tz("last_login_at").notNull().defaultNow(),
    consentAt: tz("consent_at"),
  },
  (t) => [
    uniqueIndex("users_email_key").on(t.email),
    check("users_email_lowercase", sql`${t.email} = lower(${t.email})`),
    check("users_email_length", sql`char_length(${t.email}) between 3 and 320`),
  ],
).enableRLS();

export const visits = pgTable(
  "visits",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    anonId: uuid("anon_id").notNull(),
    path: text("path").notNull(),
    referrer: text("referrer"),
    createdAt: tz("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("visits_created_at_idx").on(t.createdAt),
    index("visits_anon_id_idx").on(t.anonId),
    check("visits_path_length", sql`char_length(${t.path}) between 1 and 200`),
    check("visits_referrer_length", sql`${t.referrer} is null or char_length(${t.referrer}) <= 300`),
  ],
).enableRLS();

export const interviews = pgTable(
  "interviews",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    trackId: text("track_id").notNull(),
    level: text("level", { enum: LEVELS }).notNull(),
    status: text("status", { enum: INTERVIEW_STATUSES }).notNull().default("in_progress"),
    questionIds: jsonb("question_ids").$type<string[]>().notNull(),
    currentIndex: integer("current_index").notNull().default(0),
    followupsUsed: integer("followups_used").notNull().default(0),
    resumeClaims: jsonb("resume_claims").$type<ResumeClaimsData>(),
    startedAt: tz("started_at").notNull().defaultNow(),
    finishedAt: tz("finished_at"),
    lastActivityAt: tz("last_activity_at").notNull().defaultNow(),
  },
  (t) => [
    index("interviews_user_status_idx").on(t.userId, t.status),
    index("interviews_started_at_idx").on(t.startedAt),
    // At most one active interview per user.
    uniqueIndex("interviews_one_active_per_user")
      .on(t.userId)
      .where(sql`${t.status} in ('in_progress', 'paused')`),
    check("interviews_level_check", sql`${t.level} in (${inList(LEVELS)})`),
    check("interviews_status_check", sql`${t.status} in (${inList(INTERVIEW_STATUSES)})`),
    check("interviews_current_index_check", sql`${t.currentIndex} >= 0`),
    check("interviews_followups_used_check", sql`${t.followupsUsed} >= 0`),
    check("interviews_question_ids_array", sql`jsonb_typeof(${t.questionIds}) = 'array'`),
  ],
).enableRLS();

export const turns = pgTable(
  "turns",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Strict insertion order within an interview. */
    seq: bigint("seq", { mode: "number" }).generatedAlwaysAsIdentity(),
    interviewId: uuid("interview_id")
      .notNull()
      .references(() => interviews.id, { onDelete: "cascade" }),
    /** Null only for the closing message after the last question. */
    questionId: text("question_id"),
    role: text("role", { enum: TURN_ROLES }).notNull(),
    kind: text("kind", { enum: TURN_KINDS }).notNull(),
    text: text("text").notNull(),
    /** Client-supplied key on candidate turns; unique per interview. */
    idempotencyKey: text("idempotency_key"),
    /** On interviewer turns: the candidate turn this message replies to. */
    replyToTurnId: uuid("reply_to_turn_id").references((): AnyPgColumn => turns.id, { onDelete: "cascade" }),
    createdAt: tz("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("turns_interview_seq_idx").on(t.interviewId, t.seq),
    uniqueIndex("turns_interview_idempotency_key").on(t.interviewId, t.idempotencyKey),
    uniqueIndex("turns_reply_to_key").on(t.replyToTurnId),
    check("turns_role_check", sql`${t.role} in (${inList(TURN_ROLES)})`),
    check("turns_kind_check", sql`${t.kind} in (${inList(TURN_KINDS)})`),
    check("turns_text_length", sql`char_length(${t.text}) <= 10000`),
    check(
      "turns_idempotency_key_check",
      sql`${t.idempotencyKey} is null or (${t.role} = 'candidate' and char_length(${t.idempotencyKey}) between 8 and 100)`,
    ),
  ],
).enableRLS();

export const questionReports = pgTable(
  "question_reports",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    interviewId: uuid("interview_id")
      .notNull()
      .references(() => interviews.id, { onDelete: "cascade" }),
    questionId: text("question_id").notNull(),
    /** QuestionReport from src/ai-screening; null until scoring succeeds. */
    report: jsonb("report"),
    overallPercent: real("overall_percent"),
    model: text("model"),
    promptVersion: text("prompt_version"),
    promptHash: text("prompt_hash"),
    promptTokens: integer("prompt_tokens").notNull().default(0),
    completionTokens: integer("completion_tokens").notNull().default(0),
    status: text("status", { enum: REPORT_STATUSES }).notNull(),
    attempts: integer("attempts").notNull().default(0),
    createdAt: tz("created_at").notNull().defaultNow(),
    updatedAt: tz("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("question_reports_interview_question_key").on(t.interviewId, t.questionId),
    index("question_reports_status_idx").on(t.status),
    check("question_reports_status_check", sql`${t.status} in (${inList(REPORT_STATUSES)})`),
    check(
      "question_reports_percent_check",
      sql`${t.overallPercent} is null or (${t.overallPercent} >= 0 and ${t.overallPercent} <= 100)`,
    ),
    check("question_reports_ok_has_report", sql`${t.status} <> 'ok' or ${t.report} is not null`),
    check("question_reports_tokens_check", sql`${t.promptTokens} >= 0 and ${t.completionTokens} >= 0 and ${t.attempts} >= 0`),
  ],
).enableRLS();

export const overrides = pgTable(
  "overrides",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    interviewId: uuid("interview_id")
      .notNull()
      .references(() => interviews.id, { onDelete: "cascade" }),
    questionId: text("question_id").notNull(),
    criterion: text("criterion").notNull(),
    originalScore: integer("original_score").notNull(),
    newScore: integer("new_score").notNull(),
    reason: text("reason").notNull(),
    byEmail: text("by_email").notNull(),
    createdAt: tz("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("overrides_interview_idx").on(t.interviewId, t.questionId),
    check("overrides_original_score_check", sql`${t.originalScore} between 0 and 4`),
    check("overrides_new_score_check", sql`${t.newScore} between 0 and 4`),
    check("overrides_reason_length", sql`char_length(${t.reason}) between 1 and 1000`),
    check("overrides_by_email_lowercase", sql`${t.byEmail} = lower(${t.byEmail})`),
  ],
).enableRLS();

/** Stored in interviews.resume_claims for the resume track. */
export interface ResumeClaimsData {
  claims: { claim: string; project: string | null }[];
  /** questionId -> values used to fill that resume template. */
  fills: Record<string, { claim: string; project: string }>;
}
