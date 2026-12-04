// Drizzle implementation of the admin repository. Server-side only. Aggregates run in SQL; every list
// has a stable order (the chosen sort, then id) and an explicit limit.
import { and, asc, desc, eq, gte, ilike, inArray, or, sql, type SQL } from "drizzle-orm";
import type { Level, QuestionReport } from "@/ai-screening";
import type { FunnelCounts } from "@/lib/admin/types";
import { getDb, type Db } from "@/server/db/client";
import { adminAudit, answerParts, interviews, overrides, questionReports, turns, users, visits } from "@/server/db/schema";
import type { TurnMeta } from "@/server/interview/brain-state";
import type {
  AdminInterviewRow,
  AdminRepo,
  AdminTurnRow,
  AdminUserRow,
  AuditWrite,
  CandidateData,
  ListFilter,
  OverrideRow,
  ReportRow,
  TrendRow,
} from "./repo";

type InterviewRow = typeof interviews.$inferSelect;
type UserRow = typeof users.$inferSelect;

const toInterview = (r: InterviewRow): AdminInterviewRow => ({ ...r, level: r.level as Level, memoryNotes: r.memoryNotes ?? {} });
const toUser = (u: UserRow): AdminUserRow => ({
  id: u.id,
  email: u.email,
  name: u.name,
  image: u.image,
  consentAt: u.consentAt,
  isDemo: u.isDemo,
});

/** Escape LIKE wildcards in user input. */
export const likePattern = (q: string) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

const n = (v: unknown) => Number(v ?? 0);
/** Timestamp parameter for raw SQL (the driver needs a string here, not a Date). */
const ts = (d: Date) => sql`${d.toISOString()}::timestamptz`;

export class DrizzleAdminRepo implements AdminRepo {
  constructor(private readonly db: Db = getDb()) {}

  async funnel(from: Date | null, includeDemo: boolean): Promise<FunnelCounts> {
    const demoV = includeDemo ? sql`true` : sql`${visits.isDemo} = false`;
    const demoU = includeDemo ? sql`true` : sql`${users.isDemo} = false`;
    const demoI = includeDemo ? sql`true` : sql`${interviews.isDemo} = false`;
    const fromV = from ? sql`${visits.createdAt} >= ${ts(from)}` : sql`true`;
    const fromU = from ? sql`(${users.lastLoginAt} >= ${ts(from)} or ${users.firstLoginAt} >= ${ts(from)})` : sql`true`;
    const fromI = from ? sql`${interviews.startedAt} >= ${ts(from)}` : sql`true`;
    const [row] = await this.db.execute<{
      visitors: string;
      signed_in: string;
      started: string;
      completed: string;
      abandoned: string;
      in_progress: string;
    }>(sql`
      select
        (select count(distinct ${visits.anonId}) from ${visits} where ${fromV} and ${demoV}) as visitors,
        (select count(*) from ${users} where ${fromU} and ${demoU}) as signed_in,
        i.started, i.completed, i.abandoned, i.in_progress
      from (
        select
          count(*) as started,
          count(*) filter (where ${interviews.status} = 'completed') as completed,
          count(*) filter (where ${interviews.status} = 'abandoned') as abandoned,
          count(*) filter (where ${interviews.status} = 'in_progress') as in_progress
        from ${interviews} where ${fromI} and ${demoI}
      ) i`);
    return {
      visitors: n(row?.visitors),
      signedIn: n(row?.signed_in),
      started: n(row?.started),
      completed: n(row?.completed),
      abandoned: n(row?.abandoned),
      inProgress: n(row?.in_progress),
    };
  }

  async trend(from: Date, includeDemo: boolean): Promise<TrendRow[]> {
    const demoV = includeDemo ? sql`true` : sql`${visits.isDemo} = false`;
    const demoI = includeDemo ? sql`true` : sql`${interviews.isDemo} = false`;
    const rows = await this.db.execute<{ day: string; visitors: string; started: string; completed: string }>(sql`
      with v as (
        select to_char(${visits.createdAt} at time zone 'UTC', 'YYYY-MM-DD') as day, count(distinct ${visits.anonId}) as visitors
        from ${visits} where ${visits.createdAt} >= ${ts(from)} and ${demoV} group by 1
      ), s as (
        select to_char(${interviews.startedAt} at time zone 'UTC', 'YYYY-MM-DD') as day, count(*) as started
        from ${interviews} where ${interviews.startedAt} >= ${ts(from)} and ${demoI} group by 1
      ), c as (
        select to_char(${interviews.finishedAt} at time zone 'UTC', 'YYYY-MM-DD') as day, count(*) as completed
        from ${interviews}
        where ${interviews.status} = 'completed' and ${interviews.finishedAt} >= ${ts(from)} and ${demoI} group by 1
      )
      select coalesce(v.day, s.day, c.day) as day,
        coalesce(v.visitors, 0) as visitors, coalesce(s.started, 0) as started, coalesce(c.completed, 0) as completed
      from v full join s on s.day = v.day full join c on c.day = coalesce(v.day, s.day)
      order by 1`);
    return rows.map((r) => ({ date: r.day, visitors: n(r.visitors), started: n(r.started), completed: n(r.completed) }));
  }

  async firstActivity(includeDemo: boolean): Promise<Date | null> {
    const demoV = includeDemo ? sql`true` : sql`${visits.isDemo} = false`;
    const demoI = includeDemo ? sql`true` : sql`${interviews.isDemo} = false`;
    const [row] = await this.db.execute<{ first: string | Date | null }>(sql`
      select least(
        (select min(${visits.createdAt}) from ${visits} where ${demoV}),
        (select min(${interviews.startedAt}) from ${interviews} where ${demoI})
      ) as first`);
    return row?.first ? new Date(row.first) : null;
  }

  async hasDemoData(): Promise<boolean> {
    const [row] = await this.db.execute<{ yes: boolean }>(sql`
      select exists(select 1 from ${interviews} where ${interviews.isDemo})
        or exists(select 1 from ${visits} where ${visits.isDemo}) as yes`);
    return row?.yes === true;
  }

  private where(f: ListFilter): SQL | undefined {
    const parts: (SQL | undefined)[] = [];
    if (f.q) {
      const p = likePattern(f.q);
      parts.push(or(ilike(users.name, p), ilike(users.email, p)));
    }
    if (f.status) parts.push(eq(interviews.status, f.status));
    if (f.trackId) parts.push(eq(interviews.trackId, f.trackId));
    if (f.level) parts.push(eq(interviews.level, f.level));
    if (!f.includeDemo) parts.push(eq(interviews.isDemo, false));
    if (f.startedFrom) parts.push(gte(interviews.startedAt, f.startedFrom));
    return parts.length ? and(...parts) : undefined;
  }

  async listInterviews(f: ListFilter, offset: number, limit: number) {
    const where = this.where(f);
    const dir = f.dir === "asc" ? asc : desc;
    const order =
      f.sort === "name"
        ? [dir(sql`lower(coalesce(${users.name}, ${users.email}))`), dir(interviews.id)]
        : f.sort === "activity"
          ? [dir(interviews.lastActivityAt), dir(interviews.id)]
          : [dir(interviews.startedAt), dir(interviews.id)];
    const integrityCount = sql<number>`(
      select coalesce(sum(jsonb_array_length(${turns.integrity})), 0)::int from ${turns}
      where ${turns.interviewId} = ${interviews.id} and ${turns.integrity} is not null
    )`;
    const [rows, [{ total }]] = await Promise.all([
      this.db
        .select({ interview: interviews, user: users, integrityCount })
        .from(interviews)
        .innerJoin(users, eq(users.id, interviews.userId))
        .where(where)
        .orderBy(...order)
        .offset(offset)
        .limit(limit),
      this.db
        .select({ total: sql<number>`count(*)::int` })
        .from(interviews)
        .innerJoin(users, eq(users.id, interviews.userId))
        .where(where),
    ]);
    return {
      rows: rows.map((r) => ({ interview: toInterview(r.interview), user: toUser(r.user), integrityCount: n(r.integrityCount) })),
      total: n(total),
    };
  }

  async getInterview(id: string) {
    const [row] = await this.db
      .select({ interview: interviews, user: users })
      .from(interviews)
      .innerJoin(users, eq(users.id, interviews.userId))
      .where(eq(interviews.id, id))
      .limit(1);
    return row ? { interview: toInterview(row.interview), user: toUser(row.user) } : null;
  }

  async listTurnsWithSignals(interviewId: string): Promise<AdminTurnRow[]> {
    const rows = await this.db.select().from(turns).where(eq(turns.interviewId, interviewId)).orderBy(asc(turns.seq));
    return rows.map((r) => ({ ...r, seq: Number(r.seq), meta: (r.meta as TurnMeta | null) ?? null }));
  }

  async listReports(ids: string[]): Promise<ReportRow[]> {
    if (!ids.length) return [];
    const rows = await this.db
      .select({
        interviewId: questionReports.interviewId,
        questionId: questionReports.questionId,
        status: questionReports.status,
        report: questionReports.report,
        overallPercent: questionReports.overallPercent,
        model: questionReports.model,
        promptVersion: questionReports.promptVersion,
        promptHash: questionReports.promptHash,
        attempts: questionReports.attempts,
      })
      .from(questionReports)
      .where(inArray(questionReports.interviewId, ids))
      .orderBy(asc(questionReports.createdAt), asc(questionReports.id));
    return rows.map((r) => ({ ...r, report: (r.report as QuestionReport | null) ?? null }));
  }

  async listOverrides(ids: string[]): Promise<OverrideRow[]> {
    if (!ids.length) return [];
    return this.db
      .select()
      .from(overrides)
      .where(inArray(overrides.interviewId, ids))
      .orderBy(asc(overrides.createdAt), asc(overrides.id));
  }

  async insertOverride(o: Omit<OverrideRow, "id" | "createdAt">, audit: AuditWrite, now: Date) {
    return this.db.transaction(async (tx) => {
      const [row] = await tx.insert(overrides).values({ ...o, createdAt: now }).returning();
      await tx.insert(adminAudit).values({ ...audit, createdAt: now });
      return row;
    });
  }

  async deleteInterview(interviewId: string, audit: AuditWrite, now: Date) {
    return this.db.transaction(async (tx) => {
      // turns, question_reports and overrides cascade from the interview (ON DELETE CASCADE).
      const [gone] = await tx.delete(interviews).where(eq(interviews.id, interviewId)).returning({ userId: interviews.userId });
      if (!gone) return null;
      const deletedUsers = await tx
        .delete(users)
        .where(and(eq(users.id, gone.userId), sql`not exists (select 1 from ${interviews} where ${interviews.userId} = ${gone.userId})`))
        .returning({ id: users.id });
      await tx.insert(adminAudit).values({ ...audit, createdAt: now });
      return { deletedUser: deletedUsers.length > 0 };
    });
  }

  async insertAudit(audit: AuditWrite, now: Date) {
    await this.db.insert(adminAudit).values({ ...audit, createdAt: now });
  }

  async getCandidateData(userId: string): Promise<CandidateData | null> {
    const [user] = await this.db.select().from(users).where(eq(users.id, userId)).limit(1);
    if (!user) return null;
    const mine = await this.db.select().from(interviews).where(eq(interviews.userId, userId)).orderBy(asc(interviews.startedAt), asc(interviews.id));
    const ids = mine.map((i) => i.id);
    const [turnRows, reportRows, overrideRows, partRows] = ids.length
      ? await Promise.all([
          this.db.select().from(turns).where(inArray(turns.interviewId, ids)).orderBy(asc(turns.seq)),
          this.db.select().from(questionReports).where(inArray(questionReports.interviewId, ids)).orderBy(asc(questionReports.createdAt)),
          this.db.select().from(overrides).where(inArray(overrides.interviewId, ids)).orderBy(asc(overrides.createdAt)),
          this.db.select().from(answerParts).where(inArray(answerParts.interviewId, ids)).orderBy(asc(answerParts.createdAt), asc(answerParts.part)),
        ])
      : [[], [], [], []];
    return {
      user: { ...toUser(user), firstLoginAt: user.firstLoginAt, lastLoginAt: user.lastLoginAt },
      interviews: mine.map(toInterview),
      turns: turnRows.map((t) => ({ ...t, seq: Number(t.seq) })),
      reports: reportRows.map((r) => ({ ...r, report: r.report as QuestionReport | null })),
      overrides: overrideRows,
      answerParts: partRows,
    };
  }

  async deleteCandidateData(userId: string, audit: (counts: { interviews: number }) => AuditWrite, now: Date) {
    return this.db.transaction(async (tx) => {
      // Interviews cascade to turns, question_reports, overrides and answer_parts.
      const gone = await tx.delete(interviews).where(eq(interviews.userId, userId)).returning({ id: interviews.id });
      const [user] = await tx.delete(users).where(eq(users.id, userId)).returning({ id: users.id });
      if (!user) return null;
      const counts = { interviews: gone.length };
      await tx.insert(adminAudit).values({ ...audit(counts), createdAt: now });
      return counts;
    });
  }
}
