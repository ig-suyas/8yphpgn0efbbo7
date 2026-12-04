import { LlmError, type ChatRequest, type ChatResponse, type LlmClient } from "./LlmClient";
import type { Usage } from "../types";

/**
 * OpenAI-compatible chat client (Groq by default). SERVER-SIDE ONLY: it holds the API key.
 * All config is passed in; nothing is read from process.env here.
 */
export interface GroqConfig {
  baseUrl: string;
  apiKey: string;
  /** Model ids the app uses, e.g. { chat: "openai/gpt-oss-20b", score: "openai/gpt-oss-120b" }. */
  models: { chat: string; score: string };
  /** Per-attempt timeout. Default 30000. */
  timeoutMs?: number;
  /** Streaming: the longest silence between two pieces of a reply. Default: timeoutMs. */
  idleTimeoutMs?: number;
  /** Retries after the first attempt, on 429/5xx/network/timeout. Default 3. */
  maxRetries?: number;
  /** Backoff base. Default 500. */
  baseDelayMs?: number;
  /** Backoff ceiling. Default 8000. */
  maxDelayMs?: number;
  /** Longest Retry-After we will wait; longer values fail fast with kind "rate_limited". Default 60000. */
  maxRetryAfterMs?: number;
  /** Optional reasoning effort for reasoning models (e.g. gpt-oss): "low" | "medium" | "high". */
  reasoningEffort?: "low" | "medium" | "high";
  /** Injectables for tests. */
  fetch?: typeof fetch;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  random?: () => number;
}

export interface GroqClient extends LlmClient {
  readonly models: { chat: string; score: string };
}

const RETRYABLE_STATUS = new Set([408, 429, 500, 502, 503, 504]);

export function createGroqClient(config: GroqConfig): GroqClient {
  if (!config.apiKey?.trim()) throw new Error("createGroqClient: apiKey is required");
  if (!config.baseUrl?.trim()) throw new Error("createGroqClient: baseUrl is required");

  const base = config.baseUrl.trim().replace(/\/+$/, "");
  const apiKey = config.apiKey.trim();
  const timeoutMs = config.timeoutMs ?? 30_000;
  const idleTimeoutMs = config.idleTimeoutMs ?? timeoutMs;
  const maxRetries = config.maxRetries ?? 3;
  const baseDelayMs = config.baseDelayMs ?? 500;
  const maxDelayMs = config.maxDelayMs ?? 8_000;
  const maxRetryAfterMs = config.maxRetryAfterMs ?? 60_000;
  const doFetch = config.fetch ?? globalThis.fetch;
  const sleep = config.sleep ?? defaultSleep;
  const random = config.random ?? Math.random;

  function backoff(attempt: number): number {
    // Equal jitter: half fixed, half random.
    const exp = Math.min(maxDelayMs, baseDelayMs * 2 ** attempt);
    return Math.round(exp / 2 + random() * (exp / 2));
  }

  async function chat(req: ChatRequest): Promise<ChatResponse> {
    const body: Record<string, unknown> = {
      model: req.model,
      messages: req.messages,
    };
    if (req.temperature !== undefined) body.temperature = req.temperature;
    if (req.maxTokens !== undefined) body.max_completion_tokens = req.maxTokens;
    if (req.json) body.response_format = { type: "json_object" };
    const effort = reasoningEffortFor(req.model, config.reasoningEffort);
    if (effort) body.reasoning_effort = effort;
    const payload = JSON.stringify(body);

    let lastError: LlmError | undefined;
    const retries = req.maxRetries ?? maxRetries;
    for (let attempt = 0; attempt <= retries; attempt++) {
      if (req.signal?.aborted) throw new LlmError("aborted", "Request aborted", { attempts: attempt });

      const controller = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs);
      const onAbort = () => controller.abort();
      req.signal?.addEventListener("abort", onAbort, { once: true });

      let res: Response;
      try {
        res = await doFetch(`${base}/chat/completions`, {
          method: "POST",
          headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
          body: payload,
          signal: controller.signal,
        });
      } catch {
        clearTimeout(timer);
        req.signal?.removeEventListener("abort", onAbort);
        if (req.signal?.aborted) throw new LlmError("aborted", "Request aborted", { attempts: attempt + 1 });
        lastError = timedOut
          ? new LlmError("timeout", `Request timed out after ${timeoutMs}ms`, { attempts: attempt + 1 })
          : new LlmError("network", "Network error", { attempts: attempt + 1 });
        if (attempt < retries) {
          await sleep(backoff(attempt), req.signal);
          continue;
        }
        throw lastError;
      }

      try {
        if (res.ok) {
          const json = (await res.json().catch(() => undefined)) as unknown;
          return parseCompletion(json, attempt + 1);
        }

        const text = await safeText(res);

        // Groq JSON mode: the model produced invalid JSON. Hand the raw text back so
        // the caller's repair step can deal with it instead of failing the whole call.
        if (res.status === 400) {
          const failed = extractFailedGeneration(text);
          if (failed !== undefined) return { text: failed, usage: zeroUsage() };
        }

        const err = new LlmError("http", `HTTP ${res.status}: ${truncate(redact(text, apiKey), 300)}`, {
          status: res.status,
          attempts: attempt + 1,
        });
        if (!RETRYABLE_STATUS.has(res.status) || attempt >= retries) throw err;

        const retryAfter = parseRetryAfter(res.headers.get("retry-after"));
        if (retryAfter !== undefined && retryAfter > maxRetryAfterMs) {
          throw new LlmError("rate_limited", `Retry-After ${retryAfter}ms exceeds limit`, {
            status: res.status,
            attempts: attempt + 1,
          });
        }
        lastError = err;
        await sleep(retryAfter ?? backoff(attempt), req.signal);
      } finally {
        clearTimeout(timer);
        req.signal?.removeEventListener("abort", onAbort);
      }
    }
    throw lastError ?? new LlmError("network", "Request failed");
  }

  /**
   * Streaming chat (server-sent events). Retries 408/429/5xx/network only before the response starts;
   * once text is flowing, a broken stream throws (the caller falls back). JSON mode is never sent here:
   * the provider buffers JSON-mode output, so the caller parses the JSON itself.
   */
  async function* stream(req: ChatRequest): AsyncGenerator<{ text: string }, Usage, void> {
    const body: Record<string, unknown> = {
      model: req.model,
      messages: req.messages,
      stream: true,
      stream_options: { include_usage: true },
    };
    if (req.temperature !== undefined) body.temperature = req.temperature;
    if (req.maxTokens !== undefined) body.max_completion_tokens = req.maxTokens;
    const effort = reasoningEffortFor(req.model, config.reasoningEffort);
    if (effort) body.reasoning_effort = effort;
    const payload = JSON.stringify(body);

    let res: Response | undefined;
    let lastError: LlmError | undefined;
    // One controller per attempt: a timed-out attempt must not abort the ones after it.
    let controller = new AbortController();
    const onAbort = () => controller.abort();
    req.signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const retries = req.maxRetries ?? maxRetries;
      for (let attempt = 0; attempt <= retries && !res; attempt++) {
        if (req.signal?.aborted) throw new LlmError("aborted", "Request aborted", { attempts: attempt });
        controller = new AbortController();
        let timedOut = false;
        const timer = setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs);
        try {
          const r = await doFetch(`${base}/chat/completions`, {
            method: "POST",
            headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", Accept: "text/event-stream" },
            body: payload,
            signal: controller.signal,
          });
          clearTimeout(timer);
          if (r.ok && r.body) {
            res = r;
            break;
          }
          const text = await safeText(r);
          const err = new LlmError("http", `HTTP ${r.status}: ${truncate(redact(text, apiKey), 300)}`, { status: r.status, attempts: attempt + 1 });
          if (!RETRYABLE_STATUS.has(r.status) || attempt >= retries) throw err;
          const retryAfter = parseRetryAfter(r.headers.get("retry-after"));
          if (retryAfter !== undefined && retryAfter > maxRetryAfterMs) throw new LlmError("rate_limited", `Retry-After ${retryAfter}ms exceeds limit`, { status: r.status });
          lastError = err;
          await sleep(retryAfter ?? backoff(attempt), req.signal);
        } catch (e) {
          clearTimeout(timer);
          if (e instanceof LlmError) throw e;
          if (req.signal?.aborted) throw new LlmError("aborted", "Request aborted", { attempts: attempt + 1 });
          lastError = timedOut
            ? new LlmError("timeout", `Request timed out after ${timeoutMs}ms`, { attempts: attempt + 1 })
            : new LlmError("network", "Network error", { attempts: attempt + 1 });
          if (attempt >= retries) throw lastError;
          await sleep(backoff(attempt), req.signal);
        }
      }
      if (!res?.body) throw lastError ?? new LlmError("network", "Request failed");

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      let usage = zeroUsage();
      let thinking = false;
      for (;;) {
        let chunk: ReadableStreamReadResult<Uint8Array>;
        let stalled = false;
        const idle = setTimeout(() => {
          stalled = true;
          controller.abort();
          void reader.cancel().catch(() => {});
        }, idleTimeoutMs);
        try {
          chunk = await reader.read();
        } catch {
          throw new LlmError(stalled ? "timeout" : req.signal?.aborted ? "aborted" : "network", "Stream interrupted");
        } finally {
          clearTimeout(idle);
        }
        if (stalled) throw new LlmError("timeout", `Stream silent for ${idleTimeoutMs}ms`);
        if (chunk.done) break;
        buf += decoder.decode(chunk.value, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line.startsWith("data:")) continue;
          const data = line.slice(5).trim();
          if (!data || data === "[DONE]") continue;
          let json: {
            choices?: { delta?: { content?: unknown } }[];
            usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
            x_groq?: { usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number } };
          };
          try {
            json = JSON.parse(data);
          } catch {
            continue;
          }
          const u = json.usage ?? json.x_groq?.usage;
          if (u) {
            const p = u.prompt_tokens ?? 0;
            const c = u.completion_tokens ?? 0;
            usage = { promptTokens: p, completionTokens: c, totalTokens: u.total_tokens ?? p + c };
          }
          // Only `content` is read; reasoning deltas are ignored on purpose. Inline <think> blocks are skipped.
          let text = typeof json.choices?.[0]?.delta?.content === "string" ? (json.choices[0].delta!.content as string) : "";
          if (!text) continue;
          if (thinking || text.includes("<think>")) {
            const open = text.indexOf("<think>");
            if (open >= 0) {
              thinking = true;
              text = text.slice(0, open) + text.slice(open + 7);
            }
            const close = text.indexOf("</think>");
            if (close >= 0) {
              thinking = false;
              text = text.slice(close + 8);
            } else if (thinking) continue;
          }
          if (text) yield { text };
        }
      }
      return usage;
    } finally {
      req.signal?.removeEventListener("abort", onAbort);
    }
  }

  return { chat, stream, models: { ...config.models } };
}

function parseCompletion(json: unknown, attempts: number): ChatResponse {
  const root = json as {
    choices?: { message?: { content?: unknown } }[];
    usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
  };
  const message = root?.choices?.[0]?.message;
  if (!message) throw new LlmError("bad_response", "Response has no choices", { attempts });
  // Only `content` is read. Any `reasoning` / `reasoning_content` field is ignored on purpose.
  const content = typeof message.content === "string" ? message.content : "";
  const u = root.usage ?? {};
  const promptTokens = u.prompt_tokens ?? 0;
  const completionTokens = u.completion_tokens ?? 0;
  return {
    text: stripThinking(content),
    usage: { promptTokens, completionTokens, totalTokens: u.total_tokens ?? promptTokens + completionTokens },
  };
}

/**
 * The provider's reasoning setting for a model: gpt-oss takes low/medium/high as given; Qwen 3 only
 * knows "none" or "default", so "low" turns its thinking off. Other models get nothing.
 */
export function reasoningEffortFor(model: string, effort: GroqConfig["reasoningEffort"]): string | undefined {
  if (!effort) return undefined;
  if (/gpt-oss/i.test(model)) return effort;
  if (/qwen3/i.test(model)) return effort === "low" ? "none" : "default";
  return undefined;
}

/** Some providers inline reasoning as <think>...</think>; drop it. */
function stripThinking(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
}

function extractFailedGeneration(text: string): string | undefined {
  try {
    const body = JSON.parse(text) as { error?: { code?: string; failed_generation?: unknown } };
    if (body.error?.code === "json_validate_failed" && typeof body.error.failed_generation === "string") {
      return body.error.failed_generation;
    }
  } catch {
    // not JSON
  }
  return undefined;
}

/** Retry-After as delta-seconds or an HTTP date. Returns milliseconds. */
export function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (/^\d+(\.\d+)?$/.test(trimmed)) return Math.ceil(Number(trimmed) * 1000);
  const date = Date.parse(trimmed);
  if (Number.isNaN(date)) return undefined;
  return Math.max(0, date - Date.now());
}

function zeroUsage(): Usage {
  return { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
}

async function safeText(res: Response): Promise<string> {
  try {
    return await res.text();
  } catch {
    return "";
  }
}

function redact(text: string, secret: string): string {
  return secret ? text.split(secret).join("[redacted]") : text;
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new LlmError("aborted", "Request aborted"));
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(new LlmError("aborted", "Request aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
