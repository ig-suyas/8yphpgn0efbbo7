// Database schema (Drizzle, Postgres on Supabase). Server-side only.
// Every table has Row Level Security enabled with no policies: the app connects as the
// table owner through the transaction pooler, and Supabase's public API roles get nothing.
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import type { CandidateProfile, Question } from "@/ai-screening";
import type { IntegritySignal, RawSignals } from "@/lib/integrity";
import type { BrainState, TurnMeta } from "@/server/interview/brain-state";

const tz = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

export const INTERVIEW_STATUSES = ["in_progress", "completed", "abandoned"] as const;
export const INTERVIEW_STAGES = ["intro", "core", "closing"] as const;
export const TURN_ROLES = ["interviewer", "candidate"] as const;
export const TURN_KINDS = ["main", "followup", "clarification", "reask"] as const;
export const REPORT_STATUSES = ["ok", "pending_retry", "failed"] as const;
export const LEVELS = ["intern", "junior", "mid", "senior"] as const;

export type InterviewStatus = (typeof INTERVIEW_STATUSES)[number];
export type InterviewStage = (typeof INTERVIEW_STAGES)[number];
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
    /** Sample data from `npm run seed:demo`. Removed by `npm run seed:demo:clear`. */
    isDemo: boolean("is_demo").notNull().default(false),
  },
  (t) => [
    uniqueIndex("users_email_key").on(t.email),
    index("users_last_login_idx").on(t.lastLoginAt),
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
    /** Sample data from `npm run seed:demo`. */
    isDemo: boolean("is_demo").notNull().default(false),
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
    /** intro (not scored) until the profile and core questions are planned, then core, then closing (candidate questions, not scored). */
    stage: text("stage", { enum: INTERVIEW_STAGES }).notNull().default("intro"),
    /** Core question ids in asking order (bank ids and gen-<interviewId>-<n>). Empty during the intro. */
    questionIds: jsonb("question_ids").$type<string[]>().notNull(),
    currentIndex: integer("current_index").notNull().default(0),
    followupsUsed: integer("followups_used").notNull().default(0),
    resumeClaims: jsonb("resume_claims").$type<ResumeClaimsData>(),
    /** Hidden extractProfile output (from the intro answers). */
    candidateProfile: jsonb("candidate_profile").$type<CandidateProfile>(),
    /** Tailored questions from planQuestions, same schema as the bank. */
    generatedQuestions: jsonb("generated_questions").$type<Question[]>(),
    /** questionId -> 1 to 2 line hidden memory note written after the question finished. */
    memoryNotes: jsonb("memory_notes").$type<Record<string, string>>().notNull().default({}),
    /** Phase 8b: the conversation brain's running state (difficulty, comfort, strikes, notes). Admin-only. */
    brainState: jsonb("brain_state").$type<BrainState>(),
    startedAt: tz("started_at").notNull().defaultNow(),
    finishedAt: tz("finished_at"),
    lastActivityAt: tz("last_activity_at").notNull().defaultNow(),
    /** Sample data from `npm run seed:demo`. */
    isDemo: boolean("is_demo").notNull().default(false),
  },
  (t) => [
    index("interviews_user_status_idx").on(t.userId, t.status),
    index("interviews_started_at_idx").on(t.startedAt),
    // Admin dashboard: status filter + newest first, and "last activity" sorting.
    index("interviews_status_started_idx").on(t.status, t.startedAt),
    index("interviews_last_activity_idx").on(t.lastActivityAt),
    // At most one active interview per user.
    uniqueIndex("interviews_one_active_per_user")
      .on(t.userId)
      .where(sql`${t.status} = 'in_progress'`),
    index("interviews_status_activity_idx").on(t.status, t.lastActivityAt),
    check("interviews_level_check", sql`${t.level} in (${inList(LEVELS)})`),
    check("interviews_status_check", sql`${t.status} in (${inList(INTERVIEW_STATUSES)})`),
    check("interviews_stage_check", sql`${t.stage} in (${inList(INTERVIEW_STAGES)})`),
    check("interviews_memory_notes_object", sql`jsonb_typeof(${t.memoryNotes}) = 'object'`),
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
    /** Admin-only, advisory: raw client integrity data for a candidate answer (src/lib/integrity.ts). */
    signals: jsonb("signals").$type<RawSignals>(),
    /** Admin-only, advisory: derived integrity signals. Separate from score flags; never read by scoring. */
    integrity: jsonb("integrity").$type<IntegritySignal[]>(),
    /** Phase 8b, admin-only, interviewer turns: why this was asked (decision, reason) and latency timings. */
    meta: jsonb("meta").$type<TurnMeta>(),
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
    check("turns_signals_candidate_only", sql`(${t.signals} is null and ${t.integrity} is null) or ${t.role} = 'candidate'`),
    check("turns_meta_interviewer_only", sql`${t.meta} is null or ${t.role} = 'interviewer'`),
  ],
).enableRLS();

/**
 * Phase 8b: speech-to-text of a spoken answer, one row per chunk cut at a natural pause, until the
 * answer is finished (then the chunks are joined into the answer turn and these rows are deleted).
 * Server-side only; the text never goes back to the browser.
 */
export const answerParts = pgTable(
  "answer_parts",
  {
    interviewId: uuid("interview_id")
      .notNull()
      .references(() => interviews.id, { onDelete: "cascade" }),
    answerKey: text("answer_key").notNull(),
    part: integer("part").notNull(),
    text: text("text").notNull(),
    createdAt: tz("created_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.interviewId, t.answerKey, t.part] }),
    index("answer_parts_created_at_idx").on(t.createdAt),
    check("answer_parts_part_check", sql`${t.part} between 0 and 199`),
    check("answer_parts_text_length", sql`char_length(${t.text}) <= 6000`),
    check("answer_parts_key_length", sql`char_length(${t.answerKey}) between 8 and 100`),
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

export const ADMIN_AUDIT_ACTIONS = [
  "override",
  "retry_scoring",
  "delete_candidate",
  "export_csv",
  "view_candidate",
  "export_candidate",
  "delete_candidate_data",
  "admin_login",
  "admin_login_failed",
  "admin_sign_out",
] as const;
export type AdminAuditAction = (typeof ADMIN_AUDIT_ACTIONS)[number];

/**
 * Who did what, and when, in the admin dashboard. `target` is an interview id, a user id (whole-candidate
 * export and delete), "candidates" (the CSV export) or, for the admin password sign-in and sign-out
 * (actor "admin-password"), a keyed hash of the caller's IP address ("ip:<hash>"). Never a password.
 * No candidate personal data is stored here, so a deleted candidate leaves no email behind.
 */
export const adminAudit = pgTable(
  "admin_audit",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    actorEmail: text("actor_email").notNull(),
    action: text("action", { enum: ADMIN_AUDIT_ACTIONS }).notNull(),
    target: text("target").notNull(),
    /** Small, non-personal context (question id, criterion, row count, filters). */
    detail: jsonb("detail").$type<Record<string, string | number | boolean | null>>(),
    createdAt: tz("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("admin_audit_created_at_idx").on(t.createdAt),
    index("admin_audit_target_idx").on(t.target),
    check("admin_audit_action_check", sql`${t.action} in (${inList(ADMIN_AUDIT_ACTIONS)})`),
    check("admin_audit_actor_lowercase", sql`${t.actorEmail} = lower(${t.actorEmail})`),
    check("admin_audit_target_length", sql`char_length(${t.target}) between 1 and 200`),
  ],
).enableRLS();

/**
 * Phase 9: fixed-window rate limit counters, shared by every server instance. The key is a keyed hash
 * of the rule and the user id or IP address, so neither is stored. Expired rows are deleted.
 */
export const rateLimits = pgTable(
  "rate_limits",
  {
    key: text("key").notNull(),
    windowStart: tz("window_start").notNull(),
    count: integer("count").notNull().default(1),
    expiresAt: tz("expires_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.key, t.windowStart] }),
    index("rate_limits_expires_at_idx").on(t.expiresAt),
    check("rate_limits_count_check", sql`${t.count} >= 1`),
    check("rate_limits_key_length", sql`char_length(${t.key}) between 1 and 120`),
  ],
).enableRLS();

/** Phase 9: provider usage per UTC day, read by the usage guard before a new interview starts. */
export const dailyUsage = pgTable(
  "daily_usage",
  {
    day: date("day", { mode: "string" }).primaryKey(),
    llmCalls: integer("llm_calls").notNull().default(0),
    promptTokens: bigint("prompt_tokens", { mode: "number" }).notNull().default(0),
    completionTokens: bigint("completion_tokens", { mode: "number" }).notNull().default(0),
    sttCalls: integer("stt_calls").notNull().default(0),
    sttSeconds: integer("stt_seconds").notNull().default(0),
    updatedAt: tz("updated_at").notNull().defaultNow(),
  },
  (t) => [
    check(
      "daily_usage_not_negative",
      sql`${t.llmCalls} >= 0 and ${t.promptTokens} >= 0 and ${t.completionTokens} >= 0 and ${t.sttCalls} >= 0 and ${t.sttSeconds} >= 0`,
    ),
  ],
).enableRLS();

/** Stored in interviews.resume_claims for the resume track. */
export interface ResumeClaimsData {
  claims: { claim: string; project: string | null }[];
  /** questionId -> values used to fill that resume template. */
  fills: Record<string, { claim: string; project: string }>;
}
