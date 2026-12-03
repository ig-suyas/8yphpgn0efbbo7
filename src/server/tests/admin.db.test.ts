// Runs the admin SQL against the real database inside transactions that always roll back.
// Fake data only (example.test). Run with: npm run test:db
import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { DrizzleAdminRepo } from "@/server/admin/drizzle-repo";
import { productionAdminDeps } from "@/server/admin/deps";
import { parseListQuery } from "@/server/admin/query";
import { getCandidateDetail, getOverview, listCandidates } from "@/server/admin/service";
import { getDb, type Db } from "@/server/db/client";
import { interviews, users, visits } from "@/server/db/schema";

if (existsSync(".env.local")) process.loadEnvFile(".env.local");

class Rollback extends Error {}

async function inRollback(fn: (tx: Db) => Promise<void>) {
  try {
    await getDb().transaction(async (tx) => {
      await fn(tx as unknown as Db);
      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
}

const FROM = new Date(Date.UTC(2001, 0, 1));
const day = (d: number, h = 12) => new Date(Date.UTC(2001, 0, d, h));

describe("admin SQL on Postgres", () => {
  afterAll(async () => {
    const g = globalThis as unknown as { __wfDb?: { $client?: { end: (o: unknown) => Promise<void> } } };
    await g.__wfDb?.$client?.end({ timeout: 5 });
  });

  it("funnel counts unique visitors and outcomes on known fixtures", async () => {
    await inRollback(async (tx) => {
      // Remove existing sample rows inside the transaction so only our fixtures are sample data.
      await tx.delete(interviews).where(sql`${interviews.isDemo}`);
      await tx.delete(users).where(sql`${users.isDemo}`);
      await tx.delete(visits).where(sql`${visits.isDemo}`);
      const [a, b] = [randomUUID(), randomUUID()];
      await tx.insert(visits).values([
        { anonId: a, path: "/", createdAt: day(2), isDemo: true },
        { anonId: a, path: "/start", createdAt: day(3), isDemo: true },
        { anonId: a, path: "/", createdAt: day(3, 14), isDemo: true },
        { anonId: b, path: "/", createdAt: day(3), isDemo: true },
      ]);
      const [u1, u2] = await tx
        .insert(users)
        .values([
          { email: `db-one-${a.slice(0, 8)}@example.test`, isDemo: true, firstLoginAt: day(2), lastLoginAt: day(3) },
          { email: `db-two-${b.slice(0, 8)}@example.test`, isDemo: true, firstLoginAt: day(3), lastLoginAt: day(3) },
        ])
        .returning();
      const base = { trackId: "frontend", level: "junior" as const, questionIds: [], isDemo: true };
      await tx.insert(interviews).values([
        { ...base, userId: u1.id, status: "completed", startedAt: day(2), finishedAt: day(2, 13), lastActivityAt: day(2, 13) },
        { ...base, userId: u2.id, status: "abandoned", startedAt: day(3), lastActivityAt: day(3) },
      ]);
      const repo = new DrizzleAdminRepo(tx);
      const withSample = await repo.funnel(FROM, true);
      const without = await repo.funnel(FROM, false);
      // Real (non-sample) rows count the same in both; the difference is exactly the fixtures.
      expect({
        visitors: withSample.visitors - without.visitors,
        signedIn: withSample.signedIn - without.signedIn,
        started: withSample.started - without.started,
        completed: withSample.completed - without.completed,
        abandoned: withSample.abandoned - without.abandoned,
        inProgress: withSample.inProgress - without.inProgress,
      }).toEqual({ visitors: 2, signedIn: 2, started: 2, completed: 1, abandoned: 1, inProgress: 0 });

      const trendWith = await repo.trend(FROM, true);
      const trendWithout = await repo.trend(FROM, false);
      const pick = (rows: typeof trendWith, date: string) => rows.find((r) => r.date === date) ?? { visitors: 0, started: 0, completed: 0 };
      const d2 = pick(trendWith, "2001-01-02");
      const d3 = pick(trendWith, "2001-01-03");
      expect(pick(trendWithout, "2001-01-03")).toMatchObject({ visitors: 0, started: 0 });
      expect(d2).toMatchObject({ visitors: 1, started: 1, completed: 1 });
      expect(d3).toMatchObject({ visitors: 2, started: 1, completed: 0 });
    });
  });

  it("delete removes the interview cascade and the unused user, and writes an audit row", async () => {
    await inRollback(async (tx) => {
      const [u] = await tx.insert(users).values({ email: `db-del-${randomUUID().slice(0, 8)}@example.test`, isDemo: true }).returning();
      const [i] = await tx
        .insert(interviews)
        .values({ userId: u.id, trackId: "frontend", level: "junior", questionIds: ["fe-junior-001"], isDemo: true })
        .returning();
      await tx.execute(sql`insert into turns (interview_id, question_id, role, kind, text) values (${i.id}, 'fe-junior-001', 'candidate', 'main', 'fake answer')`);
      await tx.execute(sql`insert into question_reports (interview_id, question_id, status, attempts) values (${i.id}, 'fe-junior-001', 'pending_retry', 1)`);
      await tx.execute(
        sql`insert into overrides (interview_id, question_id, criterion, original_score, new_score, reason, by_email) values (${i.id}, 'fe-junior-001', 'State coverage', 1, 2, 'r', 'admin@example.test')`,
      );
      const repo = new DrizzleAdminRepo(tx);
      const res = await repo.deleteInterview(i.id, { actorEmail: "admin@example.test", action: "delete_candidate", target: i.id }, new Date());
      expect(res).toEqual({ deletedUser: true });
      const left = await tx.execute<{ n: number }>(sql`
        select (select count(*) from turns where interview_id = ${i.id})
             + (select count(*) from question_reports where interview_id = ${i.id})
             + (select count(*) from overrides where interview_id = ${i.id})
             + (select count(*) from users where id = ${u.id}) as n`);
      expect(Number(left[0].n)).toBe(0);
      const audit = await tx.execute<{ n: number }>(sql`select count(*) as n from admin_audit where target = ${i.id} and action = 'delete_candidate'`);
      expect(Number(audit[0].n)).toBe(1);
    });
  });

  it("lists seeded candidates with a stable order and capped page", async () => {
    const repo = new DrizzleAdminRepo();
    const f = { q: "", status: null, trackId: null, level: null, includeDemo: true, startedFrom: null, sort: "started" as const, dir: "desc" as const };
    const a = await repo.listInterviews(f, 0, 5);
    const b = await repo.listInterviews(f, 0, 5);
    expect(a.rows.map((r) => r.interview.id)).toEqual(b.rows.map((r) => r.interview.id));
    expect(a.rows.length).toBeLessThanOrEqual(5);
    const search = await repo.listInterviews({ ...f, q: "%" }, 0, 5);
    // A literal % in the search is escaped, so it matches nothing unless a name contains "%".
    expect(search.rows.every((r) => `${r.user.name}${r.user.email}`.includes("%"))).toBe(true);
  });

  it("service end to end on the seeded sample data (overview, list, detail)", async () => {
    const deps = productionAdminDeps();
    for (const range of ["7d", "30d", "all"] as const) {
      const o = await getOverview(deps, range, true);
      expect(o.steps).toHaveLength(4);
      expect(o.trend.length).toBeGreaterThan(0);
    }
    const list = await listCandidates(deps, parseListQuery({ pageSize: "500" }));
    expect(list.query.pageSize).toBe(100);
    const sample = list.rows.find((r) => r.isDemo && r.status === "completed");
    if (!sample) return; // seed not run
    const d = await getCandidateDetail(deps, sample.id);
    expect(d?.questions.length).toBe(8);
    expect(d?.transcript.length).toBeGreaterThan(10);
    expect(d?.overall.current).not.toBeNull();
  });
});
