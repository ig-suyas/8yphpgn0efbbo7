// Fixed-window rate limits, counted in Postgres so they hold across serverless instances. One atomic
// upsert counts a hit for the user and for the IP address. Keys are keyed hashes: no email, user id
// or IP address is stored. If the database cannot be reached, counting falls back to this instance.
import { logEvent } from "./log";
import { createHmac } from "node:crypto";
import { DrizzleRateStore } from "./db/rate-store";
import { HttpError } from "./http";

export interface RateRule {
  name: string;
  windowMs: number;
  /** Hits allowed per window for one signed-in user (or anonymous visitor id). */
  perUser: number;
  /** Hits allowed per window from one IP address, over all users (higher: networks are shared). */
  perIp: number;
}

const MINUTE = 60_000;
const rule = (name: string, windowMs: number, perUser: number, perIp: number): RateRule => ({ name, windowMs, perUser, perIp });

export const LIMITS = {
  /** Starting a Google sign-in and returning from it (by IP only: nobody is signed in yet). */
  signIn: rule("sign_in", 10 * MINUTE, 30, 30),
  /** Starting interviews (each start can call the LLM for resume claims). */
  start: rule("start", 60 * MINUTE, 5, 20),
  /** Answers (each can call the LLM up to three times). */
  answer: rule("answer", MINUTE, 30, 90),
  /** Voice answers (each is one speech-to-text call, then the same work as a text answer). */
  answerAudio: rule("answer_audio", MINUTE, 20, 60),
  /** Chunks of a spoken answer, cut at pauses while the candidate talks (one speech-to-text call each). */
  answerChunk: rule("answer_chunk", MINUTE, 60, 180),
  /** Leaving the call. */
  leave: rule("leave", MINUTE, 10, 30),
  /** Reads (GET current, also the keep-alive). */
  general: rule("general", MINUTE, 120, 360),
  /** Anonymous visit pings, per anonymous id and IP, plus a global cap. */
  visit: rule("visit", MINUTE, 60, 120),
  visitGlobal: rule("visit_global", MINUTE, 1_000, 1_000),
  adminRead: rule("admin_read", MINUTE, 120, 240),
  adminWrite: rule("admin_write", MINUTE, 30, 60),
  adminExport: rule("admin_export", MINUTE, 10, 20),
  /** Wrong admin passwords: 5 per IP per 15 minutes, and 30 per hour over everyone (subject user "all"). */
  adminPasswordIp: rule("admin_password_ip", 15 * MINUTE, 5, 5),
  adminPasswordGlobal: rule("admin_password_global", 60 * MINUTE, 30, 30),
} as const;

export interface RateHit {
  key: string;
  windowStart: number;
  expiresAt: number;
}

export interface RateStore {
  /** Count one hit on each key in its window, atomically. Returns the new counts, in order. */
  increment(hits: readonly RateHit[], now: number): Promise<number[]>;
  /** Current counts without counting a hit (0 for a key with no row in its window). */
  peek(hits: readonly RateHit[], now: number): Promise<number[]>;
}

export class MemoryRateStore implements RateStore {
  private readonly rows = new Map<string, { count: number; expiresAt: number }>();

  async increment(hits: readonly RateHit[], now: number): Promise<number[]> {
    if (this.rows.size > 10_000) this.prune(now);
    // No await between read and write, so parallel callers cannot count the same number twice.
    return hits.map((h) => {
      const id = `${h.key}@${h.windowStart}`;
      const row = this.rows.get(id) ?? { count: 0, expiresAt: h.expiresAt };
      row.count += 1;
      this.rows.set(id, row);
      return row.count;
    });
  }

  async peek(hits: readonly RateHit[], now: number): Promise<number[]> {
    return hits.map((h) => {
      const row = this.rows.get(`${h.key}@${h.windowStart}`);
      return row && row.expiresAt > now ? row.count : 0;
    });
  }

  prune(now: number): void {
    for (const [id, row] of this.rows) if (row.expiresAt <= now) this.rows.delete(id);
  }

  get size(): number {
    return this.rows.size;
  }
}

let store: RateStore = new DrizzleRateStore();
let fallback = new MemoryRateStore();

/** Tests and local tools swap the shared store. */
export function setRateStore(next: RateStore): void {
  store = next;
  fallback = new MemoryRateStore();
}

const hashKey = (scope: string, kind: "user" | "ip", value: string) =>
  `${scope.slice(0, 60)}:${kind}:${createHmac("sha256", process.env.AUTH_SECRET || "rate-limit")
    .update(`${scope}|${kind}|${value}`)
    .digest("hex")
    .slice(0, 32)}`;

/** The caller's address as the platform reports it (Vercel sets these; elsewhere a reverse proxy must). */
export function clientIp(headers: { get(name: string): string | null }): string {
  const raw = headers.get("x-vercel-forwarded-for") ?? headers.get("x-real-ip") ?? headers.get("x-forwarded-for");
  return raw?.split(",")[0].trim().toLowerCase().slice(0, 64) || "unknown";
}

export interface Subjects {
  user?: string | null;
  ip?: string | null;
}

export interface RateResult {
  ok: boolean;
  retryAfterSec: number;
}

function rateParts(limit: RateRule, subjects: Subjects, scope: string, now: number) {
  const windowStart = Math.floor(now / limit.windowMs) * limit.windowMs;
  const expiresAt = windowStart + limit.windowMs;
  const parts: { key: string; max: number }[] = [];
  if (subjects.user) parts.push({ key: hashKey(scope, "user", subjects.user), max: limit.perUser });
  if (subjects.ip) parts.push({ key: hashKey(scope, "ip", subjects.ip), max: limit.perIp });
  const hits = parts.map((p) => ({ key: p.key, windowStart, expiresAt }));
  const retryAfterSec = Math.max(1, Math.ceil((expiresAt - now) / 1000));
  return { parts, hits, retryAfterSec };
}

/** Count one hit against `rule` for each subject given. `scope` separates routes that share a rule. */
export async function checkRate(limit: RateRule, subjects: Subjects, scope = limit.name, now = Date.now()): Promise<RateResult> {
  const { parts, hits, retryAfterSec } = rateParts(limit, subjects, scope, now);
  if (!parts.length) return { ok: true, retryAfterSec: 0 };
  let counts: number[];
  try {
    counts = await store.increment(hits, now);
  } catch {
    logEvent("error", "rate-limit", "shared store unavailable; counting in this instance", { rule: limit.name });
    counts = await fallback.increment(hits, now);
  }
  if (parts.every((p, i) => counts[i] <= p.max)) return { ok: true, retryAfterSec: 0 };
  return { ok: false, retryAfterSec };
}

/**
 * Whether the subjects have already used up `rule` in this window, without counting a hit. For limits that
 * count only failures (wrong passwords): check first, count with `checkRate` only when an attempt fails.
 */
export async function isRateExhausted(limit: RateRule, subjects: Subjects, scope = limit.name, now = Date.now()): Promise<RateResult> {
  const { parts, hits, retryAfterSec } = rateParts(limit, subjects, scope, now);
  if (!parts.length) return { ok: true, retryAfterSec: 0 };
  let counts: number[];
  try {
    counts = await store.peek(hits, now);
  } catch {
    logEvent("error", "rate-limit", "shared store unavailable; reading this instance", { rule: limit.name });
    counts = await fallback.peek(hits, now);
  }
  // Also check this instance's fallback, so failures counted during an outage still lock.
  const local = await fallback.peek(hits, now);
  if (parts.every((p, i) => Math.max(counts[i], local[i]) < p.max)) return { ok: true, retryAfterSec: 0 };
  return { ok: false, retryAfterSec };
}

export function tooManyRequests(retryAfterSec: number): HttpError {
  const detail = retryAfterSec > 90 ? `Try again in about ${Math.ceil(retryAfterSec / 60)} minutes.` : undefined;
  return new HttpError(429, "rate_limited", "Too many requests. Please wait a moment and try again.", detail, {
    "Retry-After": String(retryAfterSec),
  });
}

export async function enforceRateLimit(limit: RateRule, subjects: Subjects, scope?: string, now?: number): Promise<void> {
  const r = await checkRate(limit, subjects, scope, now);
  if (!r.ok) throw tooManyRequests(r.retryAfterSec);
}
