// Groq client from env, created once. Server-side only; the key never leaves the server.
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
      timeoutMs: 25_000,
      maxRetries: 2,
    }),
  );
  return { client, chatModel: env.GROQ_MODEL_CHAT, scoreModel: env.GROQ_MODEL_SCORE, brainModel: env.GROQ_MODEL_BRAIN || env.GROQ_MODEL_CHAT };
}
