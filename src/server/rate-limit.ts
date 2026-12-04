// Simple in-memory fixed-window rate limiter, keyed per user (or anon id).
// Per server instance only: good enough for a demo; phase 9 revisits limits before any deploy.
import { HttpError } from "./http";

export class RateLimiter {
  private readonly hits = new Map<string, { count: number; resetAt: number }>();

  constructor(
    readonly limit: number,
    readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Count one hit for `key`. Returns whether it is allowed and, if not, seconds until the window resets. */
  hit(key: string): { ok: boolean; retryAfterSec: number } {
    const t = this.now();
    if (this.hits.size > 10_000) this.prune(t);
    let entry = this.hits.get(key);
    if (!entry || entry.resetAt <= t) {
      entry = { count: 0, resetAt: t + this.windowMs };
      this.hits.set(key, entry);
    }
    entry.count += 1;
    if (entry.count <= this.limit) return { ok: true, retryAfterSec: 0 };
    return { ok: false, retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - t) / 1000)) };
  }

  private prune(t: number) {
    for (const [k, v] of this.hits) if (v.resetAt <= t) this.hits.delete(k);
  }
}

export const LIMITERS = {
  /** Starting interviews (each start can call the LLM for resume claims). */
  start: new RateLimiter(5, 60 * 60_000),
  /** Answers (each can call the LLM up to three times). */
  answer: new RateLimiter(30, 60_000),
  /** Voice answers (each is one speech-to-text call, then the same work as a text answer). */
  answerAudio: new RateLimiter(20, 60_000),
  /** Chunks of a spoken answer, cut at pauses while the candidate talks (one speech-to-text call each). */
  answerChunk: new RateLimiter(60, 60_000),
  /** Leaving the call. */
  leave: new RateLimiter(10, 60_000),
  /** Reads (GET current, also the keep-alive). */
  general: new RateLimiter(120, 60_000),
  /** Anonymous visit pings, per anon id, plus a global cap. */
  visit: new RateLimiter(60, 60_000),
  visitGlobal: new RateLimiter(1_000, 60_000),
} as const;

export function enforceRateLimit(limiter: RateLimiter, key: string): void {
  const r = limiter.hit(key);
  if (!r.ok) {
    throw new HttpError(429, "rate_limited", "Too many requests. Please wait a moment and try again.", undefined, {
      "Retry-After": String(r.retryAfterSec),
    });
  }
}
