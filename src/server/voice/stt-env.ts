// Groq speech-to-text client from env, created once. Server-side only; the key never leaves the server.
import { serverEnv } from "@/server/env";
import { meterStt } from "@/server/usage";
import { createGroqStt, type SttClient } from "./stt";

let client: SttClient | undefined;

export function getStt(): SttClient {
  const env = serverEnv();
  client ??= meterStt(createGroqStt({ baseUrl: env.STT_BASE_URL ?? env.GROQ_BASE_URL, apiKey: env.STT_API_KEY ?? env.GROQ_API_KEY, model: env.GROQ_MODEL_STT }));
  return client;
}
