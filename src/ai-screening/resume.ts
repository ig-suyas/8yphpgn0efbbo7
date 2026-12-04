import { z } from "zod";
import type { LlmClient } from "./llm/LlmClient";
import { RESUME_PROMPT, buildResumeMessages, resumeRepairMessage } from "./prompts/resume";
import { LIMITS, detectInjection, sanitize } from "./guard";
import { callValidated, validateWith } from "./json";
import { RESUME_VALUE_CHARS } from "./bank";
import { asksForPrivateData, stripUrls } from "./safety";
import { ScreeningError, type Usage } from "./types";

export const MAX_RESUME_CLAIMS = 3;

const ResumeClaimsOutputSchema = z.object({
  claims: z
    .array(
      z.object({
        claim: z.string().min(1).max(500),
        project: z.string().max(500).nullable().optional(),
      }),
    )
    .max(20),
});

export interface ResumeClaim {
  claim: string;
  project: string | null;
}

export interface ExtractResumeClaimsInput {
  llm: LlmClient;
  /** Use the chat model (GROQ_MODEL_CHAT). */
  model: string;
  /** Untrusted. Sanitized, capped and sent inside the data delimiters. */
  resumeText: string;
  maxClaims?: number;
  signal?: AbortSignal;
}

export interface ExtractResumeClaimsResult {
  claims: ResumeClaim[];
  usage: Usage;
  promptVersion: string;
  promptHash: string;
}

/**
 * Pick up to 3 claims/projects from a resume to fill the resume templates.
 * Items that look like prompt injection are dropped. Throws ScreeningError("invalid_output")
 * when the model output stays invalid.
 */
export async function extractResumeClaims(input: ExtractResumeClaimsInput): Promise<ExtractResumeClaimsResult> {
  const max = Math.min(Math.max(1, input.maxClaims ?? MAX_RESUME_CLAIMS), MAX_RESUME_CLAIMS);
  const resume = sanitize(input.resumeText, LIMITS.resumeChars).text;
  if (!resume) throw new ScreeningError("invalid_input", "Resume text is empty");

  const res = await callValidated({
    llm: input.llm,
    request: {
      model: input.model,
      messages: buildResumeMessages(resume, max),
      json: true,
      temperature: 0,
      maxTokens: 512,
      signal: input.signal,
    },
    validate: (text) => validateWith(ResumeClaimsOutputSchema, text),
    repairMessage: resumeRepairMessage,
  });

  const seen = new Set<string>();
  const claims: ResumeClaim[] = [];
  for (const item of res.value.claims) {
    const claim = cleanValue(item.claim);
    const project = item.project ? cleanValue(item.project) : "";
    if (!claim) continue;
    // Claims end up inside spoken questions.
    if ([claim, project].some((v) => v && (detectInjection(v).length || asksForPrivateData(v)))) continue;
    const key = claim.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    claims.push({ claim, project: project || null });
    if (claims.length >= max) break;
  }
  return { claims, usage: res.usage, promptVersion: RESUME_PROMPT.version, promptHash: RESUME_PROMPT.hash };
}

function cleanValue(value: string): string {
  return stripUrls(sanitize(value, 500).text)
    .replace(/<[/!]?[a-z][^<>]*>/gi, " ")
    .replace(/[{}]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, RESUME_VALUE_CHARS)
    .trim();
}
