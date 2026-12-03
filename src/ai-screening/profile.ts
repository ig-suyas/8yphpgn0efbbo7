import { z } from "zod";
import type { LlmClient } from "./llm/LlmClient";
import { PROFILE_PROMPT, buildProfileMessages, profileRepairMessage } from "./prompts/profile";
import { LIMITS, detectInjection, sanitize } from "./guard";
import { callValidated, validateWith } from "./json";
import { ScreeningError, type Level, type Track, type Usage } from "./types";

export const PROFILE_SUMMARY_MAX_WORDS = 60;
export const MAX_PROFILE_PROJECTS = 3;

const words = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;

/** Hidden candidate profile built from the intro. Stored in interviews.candidate_profile. */
export const CandidateProfileSchema = z.object({
  stack: z.array(z.string().trim().min(1).max(40)).max(12),
  yearsExperience: z.number().min(0).max(60).nullable(),
  projects: z.array(z.string().trim().min(1).max(200)).max(MAX_PROFILE_PROJECTS),
  summary: z
    .string()
    .max(600)
    .refine((s) => words(s) <= PROFILE_SUMMARY_MAX_WORDS, `summary must be at most ${PROFILE_SUMMARY_MAX_WORDS} words`),
});
export type CandidateProfile = z.infer<typeof CandidateProfileSchema>;

export const EMPTY_PROFILE: CandidateProfile = Object.freeze({ stack: [], yearsExperience: null, projects: [], summary: "" }) as CandidateProfile;

export interface ExtractProfileInput {
  llm: LlmClient;
  /** Use the chat model (GROQ_MODEL_CHAT). */
  model: string;
  track: Pick<Track, "title">;
  level: Level;
  /** The candidate's intro answers. Untrusted: sanitized, capped and wrapped as data. */
  answers: string[];
  /** Optional resume claims (already extracted). Untrusted. */
  resumeClaims?: string[];
  /** Repair retries after an invalid reply. Default 0, to keep the per-turn call budget. */
  maxRepairs?: number;
  signal?: AbortSignal;
}

export interface ExtractProfileResult {
  profile: CandidateProfile;
  usage: Usage;
  promptVersion: string;
  promptHash: string;
}

/**
 * Hidden profile from the intro answers. Temperature 0, zod-validated.
 * Items that trip the injection heuristics are dropped. Throws ScreeningError("invalid_output")
 * when the model output is invalid; LLM errors propagate. Callers fall back to EMPTY_PROFILE.
 */
export async function extractProfile(input: ExtractProfileInput): Promise<ExtractProfileResult> {
  const answers = input.answers.map((a) => sanitize(a, LIMITS.answerChars).text).filter(Boolean);
  if (answers.length === 0) throw new ScreeningError("invalid_input", "No intro answers");
  const claims = (input.resumeClaims ?? []).map((c) => sanitize(c, 300).text).filter(Boolean).slice(0, 5);

  const res = await callValidated({
    llm: input.llm,
    request: {
      model: input.model,
      messages: buildProfileMessages({ trackTitle: input.track.title, level: input.level, answers, resumeClaims: claims }),
      json: true,
      temperature: 0,
      maxTokens: 400,
      signal: input.signal,
    },
    validate: (text) => validateWith(CandidateProfileSchema, text),
    repairMessage: profileRepairMessage,
    maxRepairs: input.maxRepairs ?? 0,
  });

  const clean = (s: string) => sanitize(s, 300).text.replace(/[<>{}]/g, "").replace(/\s+/g, " ").trim();
  const safe = (s: string) => s.length > 0 && detectInjection(s).length === 0;
  const unique = (xs: string[]) => [...new Map(xs.map((x) => [x.toLowerCase(), x])).values()];
  const summary = clean(res.value.summary);

  const profile: CandidateProfile = {
    stack: unique(res.value.stack.map(clean).filter(safe)).slice(0, 12),
    yearsExperience: res.value.yearsExperience,
    projects: unique(res.value.projects.map(clean).filter(safe)).slice(0, MAX_PROFILE_PROJECTS),
    summary: safe(summary) ? summary : "",
  };
  return { profile, usage: res.usage, promptVersion: PROFILE_PROMPT.version, promptHash: PROFILE_PROMPT.hash };
}
