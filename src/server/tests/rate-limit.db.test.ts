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
import { checkRate, isRateExhausted, setRateStore } from "@/server/rate-limit";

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

describe("failure-only limits in Postgres (admin password lockout)", () => {
  it("peeks without counting, and locks once the failures reach the limit", async () => {
    const store = new DrizzleRateStore();
    const now = Date.now();
    const key = `${run}:peek`;
    const hit = { key, windowStart: Math.floor(now / 900_000) * 900_000, expiresAt: Math.floor(now / 900_000) * 900_000 + 900_000 };
    expect(await store.peek([hit], now)).toEqual([0]);
    await store.increment([hit], now);
    expect(await store.peek([hit], now)).toEqual([1]);
    expect(await store.peek([hit], now)).toEqual([1]);

    setRateStore(store);
    const rule = { name: `${run}-pw`, windowMs: 900_000, perUser: 5, perIp: 5 };
    const ip = { ip: "203.0.113.9" };
    for (let i = 0; i < 5; i++) {
      expect((await isRateExhausted(rule, ip, rule.name, now)).ok).toBe(true);
      await checkRate(rule, ip, rule.name, now);
    }
    const locked = await isRateExhausted(rule, ip, rule.name, now);
    expect(locked.ok).toBe(false);
    expect(locked.retryAfterSec).toBeGreaterThan(0);
    expect((await isRateExhausted(rule, { ip: "203.0.113.10" }, rule.name, now)).ok).toBe(true);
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
