// Server-side environment. Values are never logged; errors name the variable only.
import { z } from "zod";

const ServerEnvSchema = z.object({
  DATABASE_URL: z.string().min(1),
  GROQ_API_KEY: z.string().min(1),
  GROQ_BASE_URL: z.url(),
  GROQ_MODEL_CHAT: z.string().min(1),
  GROQ_MODEL_SCORE: z.string().min(1),
  /** The conversation brain (one streamed call per turn). Defaults to the chat model; chosen by `npm run bench:brain`. */
  GROQ_MODEL_BRAIN: z.string().min(1).optional(),
  /** Speech-to-text for voice answers (phase 8). */
  GROQ_MODEL_STT: z.string().min(1).default("whisper-large-v3-turbo"),
  ADMIN_EMAILS: z.string().default(""),
});
export type ServerEnv = z.infer<typeof ServerEnvSchema>;

let cached: ServerEnv | undefined;

export function serverEnv(): ServerEnv {
  if (cached) return cached;
  const parsed = ServerEnvSchema.safeParse(process.env);
  if (!parsed.success) {
    const names = [...new Set(parsed.error.issues.map((i) => String(i.path[0])))].join(", ");
    throw new Error(`Missing or invalid server environment variables: ${names}`);
  }
  return (cached = parsed.data);
}
