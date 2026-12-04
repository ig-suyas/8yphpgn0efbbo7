// Whole-candidate export and delete against the real database (npm run test:db): the cascade really
// removes every row. Runs inside a transaction that always rolls back. Fake data only (example.test).
import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { DrizzleAdminRepo } from "@/server/admin/drizzle-repo";
import { productionAdminDeps } from "@/server/admin/deps";
import { deleteCandidateData, exportCandidateData } from "@/server/admin/service";
import { getDb, type Db } from "@/server/db/client";
import { adminAudit, answerParts, interviews, overrides, questionReports, turns, users } from "@/server/db/schema";

if (existsSync(".env.local")) process.loadEnvFile(".env.local");

class Rollback extends Error {}

describe("candidate data on Postgres", () => {
  afterAll(async () => {
    const g = globalThis as unknown as { __wfDb?: { $client?: { end: (o: unknown) => Promise<void> } } };
    await g.__wfDb?.$client?.end({ timeout: 5 });
  });

  it("exports everything, then deletes every row of that person and nobody else's", async () => {
    try {
      await getDb().transaction(async (tx) => {
        const db = tx as unknown as Db;
        const tag = randomUUID().slice(0, 8);
        const email = `db-life-${tag}@example.test`;
        const [u, other] = await db
          .insert(users)
          .values([
            { email, isDemo: true },
            { email: `db-keep-${tag}@example.test`, isDemo: true },
          ])
          .returning();
        const base = { trackId: "frontend", level: "junior" as const, questionIds: ["fe-junior-001"], isDemo: true };
        const [first, second, kept] = await db
          .insert(interviews)
          .values([
            { ...base, userId: u.id, status: "completed" },
            { ...base, userId: u.id, status: "abandoned" },
            { ...base, userId: other.id, status: "completed" },
          ])
          .returning();
        for (const i of [first, second, kept]) {
          await db.insert(turns).values({ interviewId: i.id, questionId: "fe-junior-001", role: "candidate", kind: "main", text: `answer ${i.id}`, idempotencyKey: `key-${i.id}` });
          await db.insert(questionReports).values({ interviewId: i.id, questionId: "fe-junior-001", status: "pending_retry" });
          await db.insert(overrides).values({ interviewId: i.id, questionId: "fe-junior-001", criterion: "c", originalScore: 1, newScore: 2, reason: "fake", byEmail: "db-admin@example.test" });
          await db.insert(answerParts).values({ interviewId: i.id, answerKey: "answer-key-1", part: 0, text: "fake part" });
        }

        const deps = { ...productionAdminDeps(), admin: new DrizzleAdminRepo(db) };
        const actor = { email: "db-admin@example.test" };
        const out = await exportCandidateData(deps, actor, u.id);
        expect(out.interviews).toHaveLength(2);
        for (const i of out.interviews) expect([i.turns.length, i.reports.length, i.overrides.length, i.unfinishedAnswerParts.length]).toEqual([1, 1, 1, 1]);
        expect(JSON.stringify(out)).not.toContain(kept.id);

        expect(await deleteCandidateData(deps, actor, u.id, email)).toEqual({ interviews: 2 });
        const mine = [first.id, second.id];
        for (const table of [turns, questionReports, overrides, answerParts]) {
          expect(await db.select().from(table).where(inArray(table.interviewId, mine))).toHaveLength(0);
          expect(await db.select().from(table).where(eq(table.interviewId, kept.id))).toHaveLength(1);
        }
        expect(await db.select().from(interviews).where(eq(interviews.userId, u.id))).toHaveLength(0);
        expect(await db.select().from(users).where(inArray(users.id, [u.id, other.id]))).toHaveLength(1);
        const audit = await db.select().from(adminAudit).where(eq(adminAudit.target, u.id));
        expect(audit.map((a) => a.action).sort()).toEqual(["delete_candidate_data", "export_candidate"]);
        expect(JSON.stringify(audit)).not.toContain(email);
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    }
  });
});
