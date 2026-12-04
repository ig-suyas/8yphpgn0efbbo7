// Postgres counters for the rate limits (migration 0004). Server-side only.
import { and, eq, gt, inArray, lt, sql } from "drizzle-orm";
import type { RateHit, RateStore } from "@/server/rate-limit";
import { getDb, type Db } from "./client";
import { rateLimits } from "./schema";

const PRUNE_EVERY_MS = 10 * 60_000;

export class DrizzleRateStore implements RateStore {
  private prunedAt = 0;

  constructor(private readonly db: () => Db = getDb) {}

  /** One statement counts every hit: concurrent requests, on any instance, each get their own number. */
  async increment(hits: readonly RateHit[], now: number): Promise<number[]> {
    // Rows are always locked in the same order, so two requests cannot deadlock each other.
    const sorted = [...hits].sort((a, b) => (a.key < b.key ? -1 : 1));
    const rows = await this.db()
      .insert(rateLimits)
      .values(sorted.map((h) => ({ key: h.key, windowStart: new Date(h.windowStart), expiresAt: new Date(h.expiresAt), count: 1 })))
      .onConflictDoUpdate({ target: [rateLimits.key, rateLimits.windowStart], set: { count: sql`${rateLimits.count} + 1` } })
      .returning({ key: rateLimits.key, count: rateLimits.count });
    await this.maybePrune(now);
    const byKey = new Map(rows.map((r) => [r.key, r.count]));
    return hits.map((h) => byKey.get(h.key) ?? 1);
  }

  /** Current counts, without counting (0 when a key has no row in its window). */
  async peek(hits: readonly RateHit[], now: number): Promise<number[]> {
    if (!hits.length) return [];
    const windowStart = new Date(hits[0].windowStart);
    const rows = await this.db()
      .select({ key: rateLimits.key, count: rateLimits.count })
      .from(rateLimits)
      .where(and(inArray(rateLimits.key, hits.map((h) => h.key)), eq(rateLimits.windowStart, windowStart), gt(rateLimits.expiresAt, new Date(now))));
    const byKey = new Map(rows.map((r) => [r.key, r.count]));
    return hits.map((h) => byKey.get(h.key) ?? 0);
  }

  /** Delete counters whose window has ended. */
  async prune(now: number): Promise<void> {
    await this.db().delete(rateLimits).where(lt(rateLimits.expiresAt, new Date(now)));
  }

  /** At most once per ten minutes per instance; a failure is retried the next time. */
  private async maybePrune(now: number): Promise<void> {
    if (now - this.prunedAt < PRUNE_EVERY_MS) return;
    this.prunedAt = now;
    await this.prune(now).catch(() => {
      this.prunedAt = 0;
    });
  }
}
