// Daily usage guard: budgets, day rollover, metering, and what happens to starts and running
// interviews once the budget is used up. Fake data only; no network, no database.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LlmClient } from "@/ai-screening";
import { submitAnswer, startInterview } from "@/server/interview/service";
import {
  DEFAULT_BUDGETS,
  MemoryUsageStore,
  assertCapacity,
  budgetsFromEnv,
  flushUsage,
  meterLlm,
  meterStt,
  recordUsage,
  secondsToNextUtcDay,
  setUsageStore,
  utcDay,
} from "@/server/usage";
import { LONG_ANSWER, USER_A, USER_B, makeDeps, newKey } from "./helpers";

const NOON = Date.UTC(2030, 0, 15, 12, 0, 0);
const START = { trackId: "backend", level: "junior" as const };

let store: MemoryUsageStore;
beforeEach(() => {
  store = new MemoryUsageStore();
  setUsageStore(store);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("budgets", () => {
  it("come from the environment, with defaults for unset or unusable values", () => {
    expect(budgetsFromEnv({})).toEqual(DEFAULT_BUDGETS);
    expect(budgetsFromEnv({ DAILY_TOKEN_BUDGET: "1000", DAILY_LLM_CALL_BUDGET: "", DAILY_STT_CALL_BUDGET: "-3" })).toEqual({
      tokens: 1000,
      llmCalls: DEFAULT_BUDGETS.llmCalls,
      sttCalls: DEFAULT_BUDGETS.sttCalls,
    });
  });

  it("refuses new starts with a friendly 503 until the next UTC day", async () => {
    vi.stubEnv("DAILY_TOKEN_BUDGET", "100");
    recordUsage({ llmCalls: 1, promptTokens: 60, completionTokens: 39 }, NOON);
    await flushUsage();
    await expect(assertCapacity(NOON)).resolves.toBeUndefined();
    recordUsage({ llmCalls: 1, promptTokens: 1 }, NOON);
    await flushUsage();
    await expect(assertCapacity(NOON)).rejects.toMatchObject({
      status: 503,
      code: "at_capacity",
      title: "We are at capacity today. Please try again tomorrow.",
      headers: { "Retry-After": String(12 * 3600) },
    });
    // The window rolls over at midnight UTC.
    await expect(assertCapacity(NOON + secondsToNextUtcDay(NOON) * 1000)).resolves.toBeUndefined();
    expect(utcDay(NOON)).toBe("2030-01-15");
  });

  it("also limits calls, and 0 turns a limit off", async () => {
    vi.stubEnv("DAILY_STT_CALL_BUDGET", "1");
    recordUsage({ sttCalls: 1 }, NOON);
    await flushUsage();
    await expect(assertCapacity(NOON)).rejects.toMatchObject({ code: "at_capacity" });
    for (const name of ["DAILY_TOKEN_BUDGET", "DAILY_LLM_CALL_BUDGET", "DAILY_STT_CALL_BUDGET"]) vi.stubEnv(name, "0");
    await expect(assertCapacity(NOON)).resolves.toBeUndefined();
  });

  it("counts parallel calls without losing any", async () => {
    for (let i = 0; i < 25; i++) recordUsage({ llmCalls: 1, promptTokens: 2 }, NOON);
    await flushUsage();
    expect(await store.get(utcDay(NOON))).toMatchObject({ llmCalls: 25, promptTokens: 50 });
  });

  it("lets a start through, and logs no detail, when usage cannot be read", async () => {
    setUsageStore({ add: async () => {}, get: async () => Promise.reject(new Error("password=hunter2")) });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(assertCapacity(NOON)).resolves.toBeUndefined();
    expect(log.mock.calls.flat().join(" ")).not.toContain("hunter2");
  });
});

describe("metering", () => {
  const usage = { promptTokens: 11, completionTokens: 7, totalTokens: 18 };

  it("counts chat, streamed and failed LLM calls", async () => {
    const inner: LlmClient = {
      chat: async (r) => {
        if (r.model === "down") throw new Error("down");
        return { text: "ok", usage };
      },
      stream: async function* () {
        yield { text: "a" };
        yield { text: "b" };
        return usage;
      },
    };
    const llm = meterLlm(inner);
    await llm.chat({ model: "m", messages: [] });
    await expect(llm.chat({ model: "down", messages: [] })).rejects.toThrow("down");
    const stream = llm.stream!({ model: "m", messages: [] });
    let text = "";
    let step = await stream.next();
    for (; !step.done; step = await stream.next()) text += step.value.text;
    expect(text).toBe("ab");
    expect(step.value).toEqual(usage);
    await flushUsage();
    expect(await store.get(utcDay(Date.now()))).toMatchObject({ llmCalls: 3, promptTokens: 22, completionTokens: 14 });
    expect(meterLlm({ chat: inner.chat }).stream).toBeUndefined();
  });

  it("counts speech-to-text calls and seconds", async () => {
    const stt = meterStt({ transcribe: async () => ({ text: "hi", duration: 3.2, segments: [] }) });
    await stt.transcribe({ audio: new Blob(["x"]), filename: "a.webm" });
    await flushUsage();
    expect(await store.get(utcDay(Date.now()))).toMatchObject({ sttCalls: 1, sttSeconds: 4 });
  });
});

describe("the guard and interviews", () => {
  it("stops new interviews but lets one in progress continue", async () => {
    vi.stubEnv("DAILY_LLM_CALL_BUDGET", "1");
    const { deps: base, repo } = makeDeps();
    const deps = { ...base, assertCapacity: () => assertCapacity() };
    const first = await startInterview(deps, USER_A, START);
    recordUsage({ llmCalls: 5 });
    await flushUsage();

    await expect(startInterview(deps, USER_B, START)).rejects.toMatchObject({ status: 503, code: "at_capacity" });
    expect(await repo.findActiveInterview(USER_B)).toBeNull();
    // The running interview still answers, and its owner still gets the usual "already in progress".
    const next = await submitAnswer(deps, USER_A, first.interviewId, { idempotencyKey: newKey(), text: LONG_ANSWER });
    expect(next.status).toBe("in_progress");
    await expect(startInterview(deps, USER_A, START)).rejects.toMatchObject({ code: "active_interview" });
  });
});
