// Server-side environment. Values are never logged; errors name the variable only.
import { z } from "zod";

/** An unset variable and an empty one (`NAME=` in .env.local) mean the same thing. */
const blank = <T extends z.ZodType>(schema: T) => z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? undefined : v), schema);

const required = blank(z.string().min(1));
const optionalText = blank(z.string().min(1).optional());
const optionalMinutes = blank(z.coerce.number().positive().optional());
const optionalCount = blank(z.coerce.number().int().nonnegative().optional());

/** What the database, LLM and speech-to-text clients need. */
const ServerEnvSchema = z.object({
  DATABASE_URL: required,
  GROQ_API_KEY: required,
  GROQ_BASE_URL: blank(z.url()),
  GROQ_MODEL_CHAT: required,
  GROQ_MODEL_SCORE: required,
  /** The conversation brain (one streamed call per turn). Defaults to the chat model; chosen by `npm run bench:brain`. */
  GROQ_MODEL_BRAIN: optionalText,
  /** Per attempt, and retries after the first one, for model calls. */
  LLM_TIMEOUT_MS: blank(z.coerce.number().int().min(1_000).max(120_000).optional()),
  LLM_MAX_RETRIES: blank(z.coerce.number().int().min(0).max(5).optional()),
  /** Only when speech-to-text lives with another provider than the models. */
  STT_BASE_URL: blank(z.url().optional()),
  STT_API_KEY: optionalText,
  /** Speech-to-text for voice answers (phase 8). */
  GROQ_MODEL_STT: blank(z.string().min(1).default("whisper-large-v3-turbo")),
  ADMIN_EMAILS: blank(z.string().default("")),
});
export type ServerEnv = z.infer<typeof ServerEnvSchema>;

/** Everything the running server needs, checked once at startup (src/instrumentation.ts). */
export const StartupEnvSchema = ServerEnvSchema.extend({
  AUTH_SECRET: blank(z.string().min(16)),
  AUTH_GOOGLE_ID: required,
  AUTH_GOOGLE_SECRET: required,
  AUTH_URL: blank(z.url().optional()),
  AUTH_TRUST_HOST: optionalText,
  DAILY_TOKEN_BUDGET: optionalCount,
  DAILY_LLM_CALL_BUDGET: optionalCount,
  DAILY_STT_CALL_BUDGET: optionalCount,
  INACTIVITY_LIMIT_MINUTES: optionalMinutes,
  QUESTION_SOFT_LIMIT_MINUTES: optionalMinutes,
  NEXT_PUBLIC_INTERVIEWER_AVATAR: blank(z.enum(["on", "off"]).optional()),
  /** The admin password for /admin (secret). Unset: only Google admins (ADMIN_EMAILS) can get in. */
  ADMIN_PASSWORD: blank(z.string().min(8).max(200).optional()),
});

export interface EnvProblems {
  missing: string[];
  invalid: string[];
}

/** Which variables are missing or invalid. Names only: no value ever leaves this function. */
export function checkStartupEnv(env: Record<string, string | undefined>): EnvProblems {
  const parsed = StartupEnvSchema.safeParse(env);
  if (parsed.success) return { missing: [], invalid: [] };
  const names = [...new Set(parsed.error.issues.map((i) => String(i.path[0])))].sort();
  const absent = (n: string) => !env[n]?.trim();
  return { missing: names.filter(absent), invalid: names.filter((n) => !absent(n)) };
}

export function envProblemMessage({ missing, invalid }: EnvProblems): string {
  const parts = [
    missing.length ? `Missing environment variables: ${missing.join(", ")}.` : "",
    invalid.length ? `Invalid environment variables: ${invalid.join(", ")}.` : "",
  ].filter(Boolean);
  return `The server cannot start. ${parts.join(" ")} Set them in .env.local (or the host's settings); .env.example describes each one.`;
}

/** Throws one clear error listing every missing or invalid variable by name. */
export function assertStartupEnv(env: Record<string, string | undefined> = process.env): void {
  const problems = checkStartupEnv(env);
  if (problems.missing.length || problems.invalid.length) throw new Error(envProblemMessage(problems));
}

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
