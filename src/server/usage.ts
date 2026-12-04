// Daily usage guard. Every LLM and speech-to-text call is counted per UTC day; once a configured
// budget is used up, no NEW interview starts. Interviews already under way carry on. Counting never
// blocks or breaks a reply: a failed write is logged (without content) and dropped.
import { describeError, logEvent } from "./log";
import type { LlmClient, Usage } from "@/ai-screening";
import { DrizzleUsageStore } from "./db/usage-store";
import { HttpError } from "./http";
import type { SttClient } from "./voice/stt";

export interface UsageTotals {
  llmCalls: number;
  promptTokens: number;
  completionTokens: number;
  sttCalls: number;
  sttSeconds: number;
}

export const NO_USAGE: Readonly<UsageTotals> = Object.freeze({ llmCalls: 0, promptTokens: 0, completionTokens: 0, sttCalls: 0, sttSeconds: 0 });

export interface UsageStore {
  add(day: string, delta: Partial<UsageTotals>): Promise<void>;
  get(day: string): Promise<UsageTotals>;
}

export class MemoryUsageStore implements UsageStore {
  private readonly days = new Map<string, UsageTotals>();

  async add(day: string, delta: Partial<UsageTotals>): Promise<void> {
    const t = this.days.get(day) ?? { ...NO_USAGE };
    for (const k of Object.keys(delta) as (keyof UsageTotals)[]) t[k] += delta[k] ?? 0;
    this.days.set(day, t);
  }

  async get(day: string): Promise<UsageTotals> {
    return { ...(this.days.get(day) ?? NO_USAGE) };
  }
}

let store: UsageStore = new DrizzleUsageStore();

export function setUsageStore(next: UsageStore): void {
  store = next;
}

export interface Budgets {
  /** Prompt plus completion tokens per day. 0 turns this limit off. */
  tokens: number;
  llmCalls: number;
  sttCalls: number;
}

export const DEFAULT_BUDGETS: Readonly<Budgets> = Object.freeze({ tokens: 250_000, llmCalls: 2_000, sttCalls: 2_000 });

export function budgetsFromEnv(env: Record<string, string | undefined> = process.env): Budgets {
  const read = (name: string, fallback: number) => {
    const raw = env[name]?.trim();
    const n = raw ? Number(raw) : fallback;
    return Number.isInteger(n) && n >= 0 ? n : fallback;
  };
  return {
    tokens: read("DAILY_TOKEN_BUDGET", DEFAULT_BUDGETS.tokens),
    llmCalls: read("DAILY_LLM_CALL_BUDGET", DEFAULT_BUDGETS.llmCalls),
    sttCalls: read("DAILY_STT_CALL_BUDGET", DEFAULT_BUDGETS.sttCalls),
  };
}

export function overBudget(used: UsageTotals, budgets: Budgets): boolean {
  const hit = (value: number, max: number) => max > 0 && value >= max;
  return (
    hit(used.promptTokens + used.completionTokens, budgets.tokens) ||
    hit(used.llmCalls, budgets.llmCalls) ||
    hit(used.sttCalls, budgets.sttCalls)
  );
}

export const utcDay = (now: number) => new Date(now).toISOString().slice(0, 10);

export const secondsToNextUtcDay = (now: number) => Math.max(1, Math.ceil((86_400_000 - (now % 86_400_000)) / 1000));

/** Called before a new interview starts. Throws a calm 503 when today's budget is used up. */
export async function assertCapacity(now = Date.now()): Promise<void> {
  const budgets = budgetsFromEnv();
  if (!budgets.tokens && !budgets.llmCalls && !budgets.sttCalls) return;
  let used: UsageTotals;
  try {
    used = await store.get(utcDay(now));
  } catch {
    logEvent("error", "usage", "could not read today's usage; allowing the start");
    return;
  }
  if (!overBudget(used, budgets)) return;
  throw new HttpError(503, "at_capacity", "We are at capacity today. Please try again tomorrow.", undefined, {
    "Retry-After": String(secondsToNextUtcDay(now)),
  });
}

const pending = new Set<Promise<void>>();

/** Start writing one call's usage. `flushUsage` (run after the response) waits for the writes. */
export function recordUsage(delta: Partial<UsageTotals>, now = Date.now()): void {
  const write = store.add(utcDay(now), delta).catch((e) => logEvent("error", "usage", "could not record usage", { error: describeError(e) }));
  pending.add(write);
  void write.finally(() => pending.delete(write));
}

export async function flushUsage(): Promise<void> {
  await Promise.all([...pending]);
}

const llmDelta = (usage: Usage | undefined): Partial<UsageTotals> => ({
  llmCalls: 1,
  promptTokens: usage?.promptTokens ?? 0,
  completionTokens: usage?.completionTokens ?? 0,
});

/** Count every chat and streamed call made through this client, failed ones included. */
export function meterLlm(inner: LlmClient): LlmClient {
  const metered: LlmClient = {
    async chat(request) {
      let usage: Usage | undefined;
      try {
        const response = await inner.chat(request);
        usage = response.usage;
        return response;
      } finally {
        recordUsage(llmDelta(usage));
      }
    },
  };
  if (inner.stream) {
    metered.stream = async function* (request) {
      let usage: Usage | undefined;
      try {
        usage = yield* inner.stream!(request);
        return usage;
      } finally {
        recordUsage(llmDelta(usage));
      }
    };
  }
  return metered;
}

export function meterStt(inner: SttClient): SttClient {
  return {
    async transcribe(input) {
      let seconds = 0;
      try {
        const result = await inner.transcribe(input);
        seconds = Math.ceil(result.duration ?? 0);
        return result;
      } finally {
        recordUsage({ sttCalls: 1, sttSeconds: seconds });
      }
    },
  };
}
