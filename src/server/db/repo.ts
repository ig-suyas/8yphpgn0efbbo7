// Drizzle implementation of the interview repository, plus user and visit writes. Server-side only.
import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import type { Level } from "@/ai-screening";
import {
  ActiveInterviewExistsError,
  type InterviewRecord,
  type InterviewRepo,
  type NewInterview,
  type NewTurn,
  type ReportWrite,
  type TurnRecord,
} from "@/server/interview/repo";
import { isUniqueViolation } from "@/server/http";
import { getDb, type Db } from "./client";
import { interviews, questionReports, turns, users, visits } from "./schema";

type InterviewRow = typeof interviews.$inferSelect;
type TurnRow = typeof turns.$inferSelect;

const toInterview = (r: InterviewRow): InterviewRecord => ({ ...r, level: r.level as Level });
const toTurn = (r: TurnRow): TurnRecord => ({ ...r, seq: Number(r.seq) });

export class DrizzleInterviewRepo implements InterviewRepo {
  constructor(private readonly db: Db = getDb()) {}

  async findActiveInterview(userId: string) {
    const [row] = await this.db
      .select()
      .from(interviews)
      .where(and(eq(interviews.userId, userId), inArray(interviews.status, ["in_progress", "paused"])))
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
      throw e;
    }
  }

  async listTurns(interviewId: string) {
    const rows = await this.db.select().from(turns).where(eq(turns.interviewId, interviewId)).orderBy(asc(turns.seq));
    return rows.map(toTurn);
  }

  async findTurnByKey(interviewId: string, key: string) {
    const [row] = await this.db
      .select()
      .from(turns)
      .where(and(eq(turns.interviewId, interviewId), eq(turns.idempotencyKey, key)))
      .limit(1);
    return row ? toTurn(row) : null;
  }

  async findReply(candidateTurnId: string) {
    const [row] = await this.db.select().from(turns).where(eq(turns.replyToTurnId, candidateTurnId)).limit(1);
    return row ? toTurn(row) : null;
  }

  async insertCandidateTurn(turn: NewTurn, now: Date) {
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(turns)
        .values({ ...turn, createdAt: now })
        .onConflictDoNothing({ target: [turns.interviewId, turns.idempotencyKey] })
        .returning();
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
              eq(interviews.currentIndex, expected.currentIndex),
              eq(interviews.followupsUsed, expected.followupsUsed),
            ),
          )
          .returning();
        if (!row) return null;
        // Unique on reply_to_turn_id: a second reply to the same answer aborts the transaction.
        const [turnRow] = await tx.insert(turns).values({ ...reply, createdAt: now }).returning();
        return { interview: toInterview(row), reply: toTurn(turnRow) };
      });
    } catch (e) {
      if (isUniqueViolation(e)) return null;
      throw e;
    }
  }

  async setStatus(id: string, from: InterviewRecord["status"][], to: InterviewRecord["status"], now: Date) {
    const [row] = await this.db
      .update(interviews)
      .set({ status: to, lastActivityAt: now })
      .where(and(eq(interviews.id, id), inArray(interviews.status, from)))
      .returning();
    return row ? toInterview(row) : null;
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
