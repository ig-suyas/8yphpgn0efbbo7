// Postgres daily usage counters (migration 0004). Server-side only.
import { eq, sql } from "drizzle-orm";
import type { UsageStore, UsageTotals } from "@/server/usage";
import { getDb, type Db } from "./client";
import { dailyUsage } from "./schema";

// Types only from "@/server/usage": it imports this file, so a value import would be circular.
const ZERO: Readonly<UsageTotals> = { llmCalls: 0, promptTokens: 0, completionTokens: 0, sttCalls: 0, sttSeconds: 0 };

export class DrizzleUsageStore implements UsageStore {
  constructor(private readonly db: () => Db = getDb) {}

  /** Atomic add: concurrent calls, on any instance, never lose a count. */
  async add(day: string, delta: Partial<UsageTotals>): Promise<void> {
    const d = { ...ZERO, ...delta };
    await this.db()
      .insert(dailyUsage)
      .values({ day, ...d })
      .onConflictDoUpdate({
        target: dailyUsage.day,
        set: {
          llmCalls: sql`${dailyUsage.llmCalls} + ${d.llmCalls}`,
          promptTokens: sql`${dailyUsage.promptTokens} + ${d.promptTokens}`,
          completionTokens: sql`${dailyUsage.completionTokens} + ${d.completionTokens}`,
          sttCalls: sql`${dailyUsage.sttCalls} + ${d.sttCalls}`,
          sttSeconds: sql`${dailyUsage.sttSeconds} + ${d.sttSeconds}`,
          updatedAt: sql`now()`,
        },
      });
  }

  async get(day: string): Promise<UsageTotals> {
    const [row] = await this.db().select().from(dailyUsage).where(eq(dailyUsage.day, day));
    if (!row) return { ...ZERO };
    const { llmCalls, promptTokens, completionTokens, sttCalls, sttSeconds } = row;
    return { llmCalls, promptTokens, completionTokens, sttCalls, sttSeconds };
  }
}
