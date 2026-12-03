import { INTERVIEWER_PROMPT } from "./interviewer";
import { SCORER_PROMPT } from "./scorer";
import { PROBE_PROMPT } from "./probe";
import { RESUME_PROMPT } from "./resume";

export { INTERVIEWER_PROMPT, INTERVIEWER_PROMPT_VERSION, INTERVIEWER_TASKS, buildInterviewerMessages } from "./interviewer";
export type { InterviewerMode, InterviewerNotes, InterviewerPromptInput } from "./interviewer";
export { PROBE_PROMPT, PROBE_PROMPT_VERSION, buildProbeMessages } from "./probe";
export { RESUME_PROMPT, RESUME_PROMPT_VERSION, buildResumeMessages } from "./resume";
export { SCORER_PROMPT, SCORER_PROMPT_VERSION, buildScorerMessages } from "./scorer";
export type { ScorerPromptInput } from "./scorer";
export { sha256, type PromptMeta } from "./template";

/** Version + hash of every prompt, for logging and audit. */
export const PROMPTS = {
  interviewer: INTERVIEWER_PROMPT,
  scorer: SCORER_PROMPT,
  probe: PROBE_PROMPT,
  resume: RESUME_PROMPT,
} as const;
