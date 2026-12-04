// The model client from env, created once. Server-side only; the key never leaves the server.
// Any OpenAI-compatible provider is a configuration change (GROQ_BASE_URL, GROQ_API_KEY, GROQ_MODEL_*);
// anything else implements LlmClient and replaces createGroqClient here.
import { createGroqClient, type LlmClient } from "@/ai-screening";
import { serverEnv } from "@/server/env";
import type { LlmDeps } from "@/server/interview/service";
import { meterLlm } from "@/server/usage";

let client: LlmClient | undefined;

export function getLlm(): LlmDeps {
  const env = serverEnv();
  // Metered: every call counts toward the daily usage budget.
  client ??= meterLlm(
    createGroqClient({
      baseUrl: env.GROQ_BASE_URL,
      apiKey: env.GROQ_API_KEY,
      models: { chat: env.GROQ_MODEL_CHAT, score: env.GROQ_MODEL_SCORE },
      reasoningEffort: "low",
      timeoutMs: env.LLM_TIMEOUT_MS ?? 25_000,
      // A reply that stops arriving is cut off sooner than a slow first byte.
      idleTimeoutMs: 15_000,
      maxRetries: env.LLM_MAX_RETRIES ?? 2,
      // Someone is waiting: a longer Retry-After fails fast and the interview uses its fallbacks.
      maxRetryAfterMs: 5_000,
    }),
  );
  return { client, chatModel: env.GROQ_MODEL_CHAT, scoreModel: env.GROQ_MODEL_SCORE, brainModel: env.GROQ_MODEL_BRAIN || env.GROQ_MODEL_CHAT };
}
