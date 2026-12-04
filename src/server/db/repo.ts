// Drizzle implementation of the interview repository, plus user and visit writes. Server-side only.
import { and, asc, eq, inArray, isNotNull, lt, ne, sql } from "drizzle-orm";
import type { TurnMeta } from "@/server/interview/brain-state";
import type { Level } from "@/ai-screening";
import {
  ActiveInterviewExistsError,
  type InterviewRecord,
  type InterviewRepo,
  type NewInterview,
  type NewTurn,
  type PlanWrite,
  type ReportWrite,
  type TurnIntegrityWrite,
  type TurnRecord,
  type TurnSignalsRecord,
} from "@/server/interview/repo";
import { HttpError, isForeignKeyViolation, isUniqueViolation } from "@/server/http";
import { getDb, type Db } from "./client";
import { answerParts, interviews, questionReports, turns, users, visits } from "./schema";

type InterviewRow = typeof interviews.$inferSelect;
const toInterview = (r: InterviewRow): InterviewRecord => ({ ...r, level: r.level as Level, memoryNotes: r.memoryNotes ?? {}, brainState: r.brainState ?? null });

/**
 * Columns the flow reads for a turn. The admin-only `signals` and `integrity` columns are
 * deliberately left out, so they can never reach the interviewer or the scorer.
 */
const turnColumns = {
  id: turns.id,
  seq: turns.seq,
  interviewId: turns.interviewId,
  questionId: turns.questionId,
  role: turns.role,
  kind: turns.kind,
  text: turns.text,
  idempotencyKey: turns.idempotencyKey,
  replyToTurnId: turns.replyToTurnId,
  createdAt: turns.createdAt,
};
type TurnRow = { [K in keyof typeof turnColumns]: (typeof turns.$inferSelect)[K] };
const toTurn = (r: TurnRow): TurnRecord => ({ ...r, seq: Number(r.seq) });

export class DrizzleInterviewRepo implements InterviewRepo {
  constructor(private readonly db: Db = getDb()) {}

  async findActiveInterview(userId: string) {
    const [row] = await this.db
      .select()
      .from(interviews)
      .where(and(eq(interviews.userId, userId), eq(interviews.status, "in_progress")))
      .limit(1);
    return row ? toInterview(row) : null;
  }

  async getInterview(id: string) {
    const [row] = await this.db.select().from(interviews).where(eq(interviews.id, id)).limit(1);
    return row ? toInterview(row) : null;
  }

  async createInterview(interview: NewInterview, firstTurn: NewTurn, now: Date) {
    try {
      return await this.db.transaction(async (tx) => {
        const [row] = await tx
          .insert(interviews)
          .values({ ...interview, startedAt: now, lastActivityAt: now })
          .returning();
        await tx.insert(turns).values({ ...firstTurn, createdAt: now });
        return toInterview(row);
      });
    } catch (e) {
      if (isUniqueViolation(e)) throw new ActiveInterviewExistsError();
      // A session that outlived its account (an admin deleted this person's data).
      if (isForeignKeyViolation(e)) throw new HttpError(401, "unauthenticated", "Please sign in again.", "Your earlier data was removed.");
      throw e;
    }
  }

  async listTurns(interviewId: string) {
    const rows = await this.db.select(turnColumns).from(turns).where(eq(turns.interviewId, interviewId)).orderBy(asc(turns.seq));
    return rows.map(toTurn);
  }

  async findTurnByKey(interviewId: string, key: string) {
    const [row] = await this.db
      .select(turnColumns)
      .from(turns)
      .where(and(eq(turns.interviewId, interviewId), eq(turns.idempotencyKey, key)))
      .limit(1);
    return row ? toTurn(row) : null;
  }

  async findReply(candidateTurnId: string) {
    const [row] = await this.db.select(turnColumns).from(turns).where(eq(turns.replyToTurnId, candidateTurnId)).limit(1);
    return row ? toTurn(row) : null;
  }

  async insertCandidateTurn(turn: NewTurn, now: Date, integrity?: TurnIntegrityWrite) {
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(turns)
        .values({ ...turn, signals: integrity?.signals ?? null, integrity: integrity?.integrity ?? null, createdAt: now })
        .onConflictDoNothing({ target: [turns.interviewId, turns.idempotencyKey] })
        .returning(turnColumns);
      if (!row) return null;
      await tx.update(interviews).set({ lastActivityAt: now }).where(eq(interviews.id, turn.interviewId));
      return toTurn(row);
    });
  }

  async commitReply(args: Parameters<InterviewRepo["commitReply"]>[0]) {
    const { interviewId, expected, update, reply, now } = args;
    try {
      return await this.db.transaction(async (tx) => {
        const [row] = await tx
          .update(interviews)
          .set({ ...update, lastActivityAt: now })
          .where(
            and(
              eq(interviews.id, interviewId),
              eq(interviews.status, expected.status),
              eq(interviews.stage, expected.stage),
              eq(interviews.currentIndex, expected.currentIndex),
              eq(interviews.followupsUsed, expected.followupsUsed),
            ),
          )
          .returning();
        if (!row) return null;
        // Unique on reply_to_turn_id: a second reply to the same answer aborts the transaction.
        const [turnRow] = await tx.insert(turns).values({ ...reply, createdAt: now }).returning(turnColumns);
        return { interview: toInterview(row), reply: toTurn(turnRow) };
      });
    } catch (e) {
      if (isUniqueViolation(e)) return null;
      throw e;
    }
  }

  async setStatus(id: string, from: InterviewRecord["status"][], to: InterviewRecord["status"], now: Date) {
    // lastActivityAt keeps the real last activity; finishedAt records when it ended.
    const [row] = await this.db
      .update(interviews)
      .set({ status: to, ...(to !== "in_progress" ? { finishedAt: now } : {}) })
      .where(and(eq(interviews.id, id), inArray(interviews.status, from)))
      .returning();
    return row ? toInterview(row) : null;
  }

  async abandonIdle(cutoff: Date, now: Date) {
    const rows = await this.db
      .update(interviews)
      .set({ status: "abandoned", finishedAt: now })
      .where(and(eq(interviews.status, "in_progress"), lt(interviews.lastActivityAt, cutoff)))
      .returning({ id: interviews.id });
    return rows.length;
  }

  async touch(id: string, now: Date) {
    await this.db
      .update(interviews)
      .set({ lastActivityAt: now })
      .where(and(eq(interviews.id, id), eq(interviews.status, "in_progress")));
  }

  async setMemoryNote(interviewId: string, questionId: string, note: string) {
    await this.db
      .update(interviews)
      .set({ memoryNotes: sql`${interviews.memoryNotes} || jsonb_build_object(${questionId}::text, ${note}::text)` })
      .where(eq(interviews.id, interviewId));
  }

  async listTurnSignals(interviewId: string): Promise<TurnSignalsRecord[]> {
    const rows = await this.db
      .select({ turnId: turns.id, questionId: turns.questionId, signals: turns.signals, integrity: turns.integrity })
      .from(turns)
      .where(and(eq(turns.interviewId, interviewId), eq(turns.role, "candidate"), isNotNull(turns.integrity)))
      .orderBy(asc(turns.seq));
    return rows.map((r) => ({ ...r, integrity: r.integrity ?? [] }));
  }

  async upsertReport(report: ReportWrite, now: Date) {
    const values = { ...report, createdAt: now, updatedAt: now };
    const { interviewId: _i, questionId: _q, ...changes } = report;
    void _i;
    void _q;
    await this.db
      .insert(questionReports)
      .values(values)
      .onConflictDoUpdate({
        target: [questionReports.interviewId, questionReports.questionId],
        set: { ...changes, updatedAt: now },
        // Never overwrite a finished report.
        setWhere: ne(questionReports.status, "ok"),
      });
  }

  async getReportStatus(interviewId: string, questionId: string) {
    const [row] = await this.db
      .select({ status: questionReports.status, attempts: questionReports.attempts })
      .from(questionReports)
      .where(and(eq(questionReports.interviewId, interviewId), eq(questionReports.questionId, questionId)))
      .limit(1);
    return row ?? null;
  }

  async setPlan(interviewId: string, plan: PlanWrite) {
    const rows = await this.db
      .update(interviews)
      .set(plan)
      .where(
        and(
          eq(interviews.id, interviewId),
          eq(interviews.status, "in_progress"),
          eq(interviews.stage, "intro"),
          sql`jsonb_array_length(${interviews.questionIds}) = 0`,
        ),
      )
      .returning({ id: interviews.id });
    return rows.length > 0;
  }

  async mergeTurnMeta(turnId: string, patch: TurnMeta) {
    await this.db
      .update(turns)
      .set({ meta: sql`coalesce(${turns.meta}, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb` })
      .where(and(eq(turns.id, turnId), eq(turns.role, "interviewer")));
  }

  async listTurnMeta(interviewId: string) {
    const rows = await this.db
      .select({ turnId: turns.id, meta: turns.meta })
      .from(turns)
      .where(and(eq(turns.interviewId, interviewId), eq(turns.role, "interviewer"), isNotNull(turns.meta)))
      .orderBy(asc(turns.seq));
    return rows.map((r) => ({ turnId: r.turnId, meta: r.meta as TurnMeta }));
  }

  async putAnswerPart(interviewId: string, answerKey: string, part: number, text: string, now: Date) {
    await this.db
      .insert(answerParts)
      .values({ interviewId, answerKey, part, text, createdAt: now })
      .onConflictDoUpdate({ target: [answerParts.interviewId, answerParts.answerKey, answerParts.part], set: { text, createdAt: now } });
  }

  async listAnswerParts(interviewId: string, answerKey: string) {
    return this.db
      .select({ part: answerParts.part, text: answerParts.text })
      .from(answerParts)
      .where(and(eq(answerParts.interviewId, interviewId), eq(answerParts.answerKey, answerKey)))
      .orderBy(asc(answerParts.part));
  }

  async deleteAnswerParts(interviewId: string, answerKey: string) {
    await this.db.delete(answerParts).where(and(eq(answerParts.interviewId, interviewId), eq(answerParts.answerKey, answerKey)));
  }

  async deleteStaleAnswerParts(before: Date) {
    const rows = await this.db.delete(answerParts).where(lt(answerParts.createdAt, before)).returning({ k: answerParts.answerKey });
    return rows.length;
  }

  async listPendingReports(userId: string, limit: number) {
    return this.db
      .select({
        interviewId: questionReports.interviewId,
        questionId: questionReports.questionId,
        attempts: questionReports.attempts,
      })
      .from(questionReports)
      .innerJoin(interviews, eq(interviews.id, questionReports.interviewId))
      .where(and(eq(interviews.userId, userId), eq(questionReports.status, "pending_retry")))
      .orderBy(asc(questionReports.updatedAt))
      .limit(limit);
  }
}

// ---------- Users ----------

export interface SignInUser {
  email: string;
  name: string | null;
  image: string | null;
  /** True when the user accepted the demo notice on this sign-in. */
  consent: boolean;
}

/** Insert or update the user on sign-in. consent_at is set once and never cleared. */
export async function upsertUserOnSignIn(
  u: SignInUser,
  db: Db = getDb(),
): Promise<{ id: string; consentAt: Date | null }> {
  const now = new Date();
  const email = u.email.trim().toLowerCase();
  const [row] = await db
    .insert(users)
    .values({
      email,
      name: u.name,
      image: u.image,
      firstLoginAt: now,
      lastLoginAt: now,
      consentAt: u.consent ? now : null,
    })
    .onConflictDoUpdate({
      target: users.email,
      set: {
        name: u.name,
        image: u.image,
        lastLoginAt: now,
        consentAt: sql`coalesce(${users.consentAt}, excluded.consent_at)`,
      },
    })
    .returning({ id: users.id, consentAt: users.consentAt });
  return row;
}

// ---------- Visits ----------

export async function insertVisit(
  v: { anonId: string; path: string; referrer: string | null },
  db: Db = getDb(),
): Promise<void> {
  await db.insert(visits).values(v);
}
