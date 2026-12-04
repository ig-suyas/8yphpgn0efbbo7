import { describe, expect, it, vi } from "vitest";
import { createGroqClient, parseRetryAfter } from "../llm/groq";
import { LlmError } from "../llm/LlmClient";

const FAKE_KEY = "gsk_test_fake_key_not_real";

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
}

const ok = (content: string, extra: Record<string, unknown> = {}) =>
  json(200, {
    choices: [{ message: { role: "assistant", content, ...extra } }],
    usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 },
  });

function client(responses: (Response | Error)[]) {
  const fetchMock = vi.fn(async () => {
    const next = responses.shift();
    if (!next) throw new Error("no more responses");
    if (next instanceof Error) throw next;
    return next;
  });
  const sleeps: number[] = [];
  const c = createGroqClient({
    baseUrl: "https://example.test/openai/v1/",
    apiKey: FAKE_KEY,
    models: { chat: "chat-m", score: "score-m" },
    maxRetries: 3,
    fetch: fetchMock as unknown as typeof fetch,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    random: () => 0.5,
  });
  return { c, fetchMock, sleeps };
}

const req = { model: "chat-m", messages: [{ role: "user" as const, content: "hi" }] };

describe("groq client", () => {
  it("sends an OpenAI-compatible request and returns text + usage", async () => {
    const { c, fetchMock } = client([ok("hello")]);
    const res = await c.chat({ ...req, json: true, temperature: 0.2, maxTokens: 64 });
    expect(res).toEqual({ text: "hello", usage: { promptTokens: 12, completionTokens: 3, totalTokens: 15 } });

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://example.test/openai/v1/chat/completions");
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${FAKE_KEY}`);
    expect(JSON.parse(init.body as string)).toMatchObject({
      model: "chat-m",
      temperature: 0.2,
      max_completion_tokens: 64,
      response_format: { type: "json_object" },
    });
    expect(c.models).toEqual({ chat: "chat-m", score: "score-m" });
  });

  it("retries on 429 and honors Retry-After", async () => {
    const { c, fetchMock, sleeps } = client([
      json(429, { error: { message: "rate limited" } }, { "retry-after": "2" }),
      ok("done"),
    ]);
    const res = await c.chat(req);
    expect(res.text).toBe("done");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sleeps).toEqual([2000]);
  });

  it("retries 5xx with exponential backoff + jitter, then succeeds", async () => {
    const { c, fetchMock, sleeps } = client([json(503, {}), json(500, {}), ok("fine")]);
    expect((await c.chat(req)).text).toBe("fine");
    expect(fetchMock).toHaveBeenCalledTimes(3);
    // equal jitter with random=0.5: exp*0.75 → 500*0.75, 1000*0.75
    expect(sleeps).toEqual([375, 750]);
  });

  it("gives up after maxRetries with a typed error", async () => {
    const { c, fetchMock } = client([json(429, {}), json(429, {}), json(429, {}), json(429, {})]);
    const err = await c.chat(req).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LlmError);
    expect((err as LlmError).status).toBe(429);
    expect((err as LlmError).attempts).toBe(4);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("a request can override the retry count (0 = fail fast, no backoff wait)", async () => {
    const { c, fetchMock, sleeps } = client([json(429, {}, { "retry-after": "20" })]);
    const err = (await c.chat({ ...req, maxRetries: 0 }).catch((e: unknown) => e)) as LlmError;
    expect(err).toBeInstanceOf(LlmError);
    expect(err.status).toBe(429);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sleeps).toEqual([]);
  });

  it("does not retry 4xx (other than 408/429) and never leaks the key", async () => {
    const { c, fetchMock } = client([json(401, { error: { message: `bad key ${FAKE_KEY}` } })]);
    const err = (await c.chat(req).catch((e: unknown) => e)) as LlmError;
    expect(err.status).toBe(401);
    expect(err.message).not.toContain(FAKE_KEY);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("retries network errors", async () => {
    const { c, fetchMock } = client([new TypeError("fetch failed"), ok("back")]);
    expect((await c.chat(req)).text).toBe("back");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("fails fast when Retry-After is longer than allowed", async () => {
    const { c } = client([json(429, {}, { "retry-after": "3600" })]);
    const err = (await c.chat(req).catch((e: unknown) => e)) as LlmError;
    expect(err.kind).toBe("rate_limited");
  });

  it("ignores reasoning fields and <think> blocks", async () => {
    const { c } = client([ok("<think>secret chain</think>answer", { reasoning: "long hidden reasoning" })]);
    const res = await c.chat(req);
    expect(res.text).toBe("answer");
    expect(JSON.stringify(res)).not.toContain("reasoning");
  });

  it("returns failed_generation on Groq json_validate_failed so callers can repair", async () => {
    const { c } = client([
      json(400, { error: { code: "json_validate_failed", failed_generation: "{bad json", message: "x" } }),
    ]);
    expect((await c.chat({ ...req, json: true })).text).toBe("{bad json");
  });

  it("times out a hung request and retries", async () => {
    const hang = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_, reject) => {
          init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    );
    const c = createGroqClient({
      baseUrl: "https://example.test",
      apiKey: FAKE_KEY,
      models: { chat: "a", score: "b" },
      timeoutMs: 10,
      maxRetries: 1,
      fetch: hang as unknown as typeof fetch,
      sleep: async () => {},
    });
    const err = (await c.chat(req).catch((e: unknown) => e)) as LlmError;
    expect(err.kind).toBe("timeout");
    expect(hang).toHaveBeenCalledTimes(2);
  });

  it("parses Retry-After seconds and HTTP dates", () => {
    expect(parseRetryAfter("1.5")).toBe(1500);
    expect(parseRetryAfter(null)).toBeUndefined();
    expect(parseRetryAfter("garbage")).toBeUndefined();
    const future = new Date(Date.now() + 5000).toUTCString();
    expect(parseRetryAfter(future)).toBeGreaterThan(3000);
  });
});
