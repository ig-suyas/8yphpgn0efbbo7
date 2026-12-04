// Passing failures (model provider rate limits and errors, a silent stream, a lost database
// connection) never end an interview: bounded retries, a calm retryable 503, and the same answer sent
// again goes through once. Plus the health check. Fakes only, no network.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createGroqClient } from "@/ai-screening";
import { LlmError, type LlmClient } from "@/ai-screening/llm/LlmClient";
import { HttpError, errorResponse } from "@/server/http";
import { createHealthCheck } from "@/server/health";
import { MemoryInterviewRepo } from "@/server/interview/memory-repo";
import { NDJSON } from "@/server/interview/public";
import { submitAnswer, type ServiceDeps } from "@/server/interview/service";
import { readStreamEvents, replyResponse } from "@/server/interview/stream";
import { currentRequestId, sameRequest, withRequestId } from "@/server/request-context";
import { isTransient } from "@/server/transient";
import { FakeLlm, INTRO_ANSWER, LONG_ANSWER, USER_A, makeDeps, newKey, startCore } from "./helpers";

const state = vi.hoisted(() => ({ repo: null as unknown, llm: null as unknown, after: [] as (() => unknown)[] }));
vi.mock("next/server", () => ({ after: (fn: () => unknown) => void state.after.push(fn) }));
vi.mock("next/navigation", () => ({ unstable_rethrow: () => {} }));
vi.mock("@/server/auth/session", () => ({
  requireUser: async () => ({ id: "00000000-0000-4000-8000-00000000000a", email: "calm@example.test", emailVerified: true, consented: true }),
}));
vi.mock("@/server/db/repo", () => ({
  DrizzleInterviewRepo: class {
    constructor() {
      return state.repo as never;
    }
  },
}));
vi.mock("@/server/llm", () => ({ getLlm: () => ({ client: state.llm, chatModel: "c", scoreModel: "s" }) }));
vi.mock("@/server/health", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/server/health")>();
  return { ...real, databaseReachable: vi.fn(async () => true) };
});

const { POST: textPOST } = await import("@/app/api/interviews/[id]/answer/route");
const { GET: healthGET } = await import("@/app/api/health/route");
const health = await import("@/server/health");

const dbDown = () => Object.assign(new Error("Failed query"), { query: "x", cause: Object.assign(new Error("refused"), { code: "ECONNREFUSED" }) });

beforeEach(() => {
  state.after = [];
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("the model client", () => {
  const sse = (text: string) => `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`;
  const config = { baseUrl: "https://llm.example.test/v1", apiKey: "fake-key", models: { chat: "c", score: "s" }, sleep: async () => {}, random: () => 0.5 };
  const request = { model: "c", messages: [{ role: "user" as const, content: "hi" }] };
  const collect = async (client: LlmClient) => {
    let out = "";
    for await (const c of client.stream!(request)) out += c.text;
    return out;
  };

  it("gives up on a reply that goes silent part way", async () => {
    const body = new ReadableStream<Uint8Array>({ start: (c) => c.enqueue(new TextEncoder().encode(sse("hello"))) });
    const client = createGroqClient({ ...config, idleTimeoutMs: 30, fetch: async () => new Response(body) });
    await expect(collect(client)).rejects.toMatchObject({ name: "LlmError", kind: "timeout" });
  });

  it("retries after an attempt that timed out, with a fresh signal each time", async () => {
    let calls = 0;
    const client = createGroqClient({
      ...config,
      timeoutMs: 30,
      fetch: (async (_url: unknown, init: RequestInit) => {
        calls += 1;
        if (init.signal!.aborted) throw new Error("already aborted");
        if (calls === 1) await new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(new Error("aborted"))));
        return new Response(`${sse("second try")}data: [DONE]\n\n`);
      }) as typeof fetch,
    });
    expect(await collect(client)).toBe("second try");
    expect(calls).toBe(2);
  });

  it("retries 429 and 5xx a limited number of times with jitter, and fails fast on a long Retry-After", async () => {
    const waits: number[] = [];
    let calls = 0;
    const failing = (status: number, headers: Record<string, string> = {}) =>
      createGroqClient({ ...config, maxRetries: 2, baseDelayMs: 400, maxRetryAfterMs: 5_000, sleep: async (ms) => void waits.push(ms), fetch: async () => ((calls += 1), new Response("busy", { status, headers })) });
    await expect(failing(503).chat(request)).rejects.toMatchObject({ kind: "http", status: 503, attempts: 3 });
    expect(calls).toBe(3);
    expect(waits).toEqual([300, 600]);

    calls = 0;
    await expect(failing(429, { "retry-after": "90" }).chat(request)).rejects.toMatchObject({ kind: "rate_limited" });
    await expect(collect(failing(429, { "retry-after": "90" }))).rejects.toMatchObject({ kind: "rate_limited" });
    expect(calls).toBe(2);
  });
});

describe("a calm answer to passing failures", () => {
  it("knows which failures pass", () => {
    for (const e of [new LlmError("rate_limited", "x"), new LlmError("timeout", "x"), new LlmError("network", "x"), new LlmError("http", "x", { status: 502 }), dbDown(), Object.assign(new Error("x"), { code: "CONNECT_TIMEOUT" })]) expect(isTransient(e)).toBe(true);
    for (const e of [new LlmError("http", "x", { status: 401 }), new LlmError("bad_response", "x"), new Error("bug"), Object.assign(new Error("dup"), { code: "23505" }), "text"]) expect(isTransient(e)).toBe(false);
  });

  it("is a retryable 503 with Retry-After and no provider details", async () => {
    for (const e of [new LlmError("http", "HTTP 429 from the provider: organisation limit", { status: 429 }), dbDown()]) {
      const res = errorResponse(e, "test");
      expect(res.status).toBe(503);
      expect(res.headers.get("retry-after")).toBe("3");
      const text = await res.text();
      expect(JSON.parse(text)).toMatchObject({ code: "one_moment", title: "One moment, please.", requestId: expect.any(String) });
      expect(text).not.toMatch(/provider|organisation|query|ECONN|groq/i);
    }
    expect(errorResponse(new Error("bug"), "test").status).toBe(500);
    expect(errorResponse(new HttpError(404, "not_found", "Not found."), "test").status).toBe(404);
  });

  it("is the same inside a reply that had already started", async () => {
    const res = await replyResponse(
      async (say) => {
        say!("Thanks.");
        await Promise.resolve();
        throw new LlmError("timeout", "slow");
      },
      true,
      "test",
    );
    const events = [];
    for await (const ev of readStreamEvents(res.body!)) events.push(ev);
    expect(events.at(-1)).toMatchObject({ type: "error", problem: { status: 503, code: "one_moment" } });
  });

  it("lets the interview resume: the same answer sent again after a database drop is saved once", async () => {
    const h = makeDeps();
    // Real time, as the route uses.
    const { interviewId } = await startCore({ ...h.deps, now: undefined });
    let broken = true;
    state.llm = h.llm;
    state.repo = new Proxy(h.repo, {
      get: (target, key) => {
        const value = Reflect.get(target, key);
        if (key === "commitReply" && broken) return async () => Promise.reject(dbDown());
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const send = () =>
      textPOST(
        new Request(`http://localhost/api/interviews/${interviewId}/answer`, {
          method: "POST",
          headers: { "Content-Type": "application/json", host: "localhost", origin: "http://localhost", Accept: NDJSON },
          body: JSON.stringify({ idempotencyKey: "resume-after-drop-01", text: LONG_ANSWER }),
        }),
        { params: Promise.resolve({ id: interviewId }) } as never,
      );
    const first = await send();
    const firstText = await first.text();
    expect(firstText).toContain("one_moment");
    broken = false;
    const second = await send();
    expect(second.status).toBe(200);
    expect(await second.text()).not.toContain("one_moment");
    expect(h.repo.turns.filter((t) => t.idempotencyKey === "resume-after-drop-01")).toHaveLength(1);
  });

  it("finishes a whole interview while the model provider is down, leaving scores for later", async () => {
    const down: LlmClient = {
      chat: async () => {
        throw new LlmError("rate_limited", "daily limit", { status: 429 });
      },
    };
    const repo = new MemoryInterviewRepo();
    const base = makeDeps(new FakeLlm());
    const deps: ServiceDeps = { ...base.deps, repo, llm: () => ({ client: down, chatModel: "c", scoreModel: "s" }) };
    const { startInterview } = await import("@/server/interview/service");
    let turn = await startInterview(deps, USER_A, { trackId: "backend", level: "junior" });
    turn = await submitAnswer(deps, USER_A, turn.interviewId, { idempotencyKey: newKey(), text: INTRO_ANSWER });
    for (let i = 0; i < 40 && !turn.done; i++) {
      turn = await submitAnswer(deps, USER_A, turn.interviewId, { idempotencyKey: newKey(), text: LONG_ANSWER });
      expect(turn.message.length).toBeGreaterThan(0);
    }
    expect(turn).toMatchObject({ done: true, status: "completed" });
    const reports = [...repo.reports.values()];
    expect(reports.length).toBeGreaterThan(0);
    expect(reports.every((r) => r.status !== "ok")).toBe(true);
  });
});

describe("request ids", () => {
  it("follow work that runs after the response", async () => {
    let late: (() => string) | undefined;
    withRequestId(new Request("http://localhost/", { headers: { "x-request-id": "trace-after-0001" } }), () => {
      late = sameRequest(() => currentRequestId());
    });
    expect(late!()).toBe("trace-after-0001");
  });
});

describe("health", () => {
  it("reports whether the database answers, and reuses the answer for a few seconds", async () => {
    let now = 0;
    let pings = 0;
    let fail = false;
    const check = createHealthCheck(
      async () => {
        pings += 1;
        if (fail) throw dbDown();
      },
      { now: () => now },
    );
    expect(await Promise.all([check(), check(), check()])).toEqual([true, true, true]);
    expect(pings).toBe(1);
    fail = true;
    now += 6_000;
    expect(await check()).toBe(false);
    expect(pings).toBe(2);
  });

  it("counts a database that does not answer in time as unreachable", async () => {
    expect(await createHealthCheck(() => new Promise(() => {}), { timeoutMs: 20 })()).toBe(false);
  });

  it("answers publicly with two words and nothing else", async () => {
    const up = await healthGET(new Request("http://localhost/api/health"));
    expect([up.status, await up.json()]).toEqual([200, { status: "ok", database: "ok" }]);
    vi.mocked(health.databaseReachable).mockResolvedValueOnce(false);
    const down = await healthGET(new Request("http://localhost/api/health"));
    expect([down.status, await down.json()]).toEqual([503, { status: "unavailable", database: "unreachable" }]);
    expect(down.headers.get("retry-after")).toBe("10");
    expect(down.headers.get("cache-control")).toBe("no-store");
  });
});
