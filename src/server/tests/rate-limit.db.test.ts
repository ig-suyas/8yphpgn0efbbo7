// Rate limit and usage counters against the real database (npm run test:db). Uses throwaway keys and
// a day far in the past, and removes its rows afterwards.
import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { eq, like } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getDb } from "@/server/db/client";
import { DrizzleRateStore } from "@/server/db/rate-store";
import { dailyUsage, rateLimits } from "@/server/db/schema";
import { DrizzleUsageStore } from "@/server/db/usage-store";
import { checkRate, setRateStore } from "@/server/rate-limit";

const run = `dbtest-${randomUUID().slice(0, 8)}`;
const DAY = "2001-01-01";

beforeAll(() => {
  if (existsSync(".env.local")) process.loadEnvFile(".env.local");
});

afterAll(async () => {
  await getDb().delete(rateLimits).where(like(rateLimits.key, `${run}%`));
  await getDb().delete(dailyUsage).where(eq(dailyUsage.day, DAY));
});

describe("rate limits in Postgres", () => {
  const limit = { name: run, windowMs: 3_600_000, perUser: 10, perIp: 1_000 };

  it("counts 20 parallel requests exactly: 10 pass, 10 are refused", async () => {
    // Two stores, as two server instances would be.
    const now = Date.now();
    const counts = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        new DrizzleRateStore().increment([{ key: `${run}:direct`, windowStart: 0, expiresAt: now + 3_600_000 }], now + i),
      ),
    );
    expect(counts.map(([n]) => n).sort((a, b) => a - b)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));

    setRateStore(new DrizzleRateStore());
    const results = await Promise.all(Array.from({ length: 20 }, () => checkRate(limit, { user: "u", ip: "203.0.113.1" }, run, now)));
    expect(results.filter((r) => r.ok)).toHaveLength(10);
  });

  it("starts again in the next window and deletes expired rows", async () => {
    const store = new DrizzleRateStore();
    const key = `${run}:window`;
    const past = Date.now() - 7_200_000;
    expect(await store.increment([{ key, windowStart: past, expiresAt: past + 1_000 }], past)).toEqual([1]);
    expect(await store.increment([{ key, windowStart: past + 1_000, expiresAt: Date.now() + 60_000 }], past)).toEqual([1]);
    await store.prune(Date.now());
    const left = await getDb().select().from(rateLimits).where(eq(rateLimits.key, key));
    expect(left).toHaveLength(1);
  });
});

describe("daily usage in Postgres", () => {
  it("adds parallel writes without losing any", async () => {
    const store = new DrizzleUsageStore();
    await getDb().delete(dailyUsage).where(eq(dailyUsage.day, DAY));
    await Promise.all(Array.from({ length: 12 }, () => store.add(DAY, { llmCalls: 1, promptTokens: 10, completionTokens: 5 })));
    await store.add(DAY, { sttCalls: 1, sttSeconds: 9 });
    expect(await store.get(DAY)).toEqual({ llmCalls: 12, promptTokens: 120, completionTokens: 60, sttCalls: 1, sttSeconds: 9 });
  });
});
