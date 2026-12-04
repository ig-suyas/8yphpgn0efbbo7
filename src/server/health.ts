// Is the app up and can it reach the database? Used by the public /api/health, which says nothing else.
import { sql } from "drizzle-orm";
import { describeError, logEvent } from "./log";

export interface HealthOptions {
  /** One answer is reused for this long, so calling the endpoint cannot load the database. */
  cacheMs?: number;
  timeoutMs?: number;
  now?: () => number;
}

export function createHealthCheck(ping: () => Promise<unknown>, { cacheMs = 5_000, timeoutMs = 3_000, now = Date.now }: HealthOptions = {}) {
  let last: { at: number; ok: Promise<boolean> } | null = null;
  const check = () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error("timed out"), { code: "ETIMEDOUT" })), timeoutMs);
    });
    return Promise.race([Promise.resolve().then(ping), limit]).then(
      () => (clearTimeout(timer), true),
      (e) => {
        clearTimeout(timer);
        logEvent("error", "health", "database unreachable", { error: describeError(e) });
        return false;
      },
    );
  };
  return (): Promise<boolean> => {
    if (!last || now() - last.at >= cacheMs) last = { at: now(), ok: check() };
    return last.ok;
  };
}

export const databaseReachable = createHealthCheck(async () => {
  const { getDb } = await import("./db/client");
  await getDb().execute(sql`select 1`);
});
