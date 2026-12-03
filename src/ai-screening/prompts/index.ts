import { INTERVIEWER_PROMPT } from "./interviewer";
import { SCORER_PROMPT } from "./scorer";
import { PROBE_PROMPT } from "./probe";
import { RESUME_PROMPT } from "./resume";
import { PROFILE_PROMPT } from "./profile";
import { PLAN_PROMPT } from "./plan";
import { MEMORY_PROMPT } from "./memory";

export { INTERVIEWER_PROMPT, INTERVIEWER_PROMPT_VERSION, INTERVIEWER_TASKS, buildInterviewerMessages } from "./interviewer";
export type { InterviewerContext, InterviewerMode, InterviewerNotes, InterviewerPromptInput } from "./interviewer";
export { PROFILE_PROMPT, PROFILE_PROMPT_VERSION, buildProfileMessages } from "./profile";
export { PLAN_PROMPT, PLAN_PROMPT_VERSION, buildPlanMessages } from "./plan";
export { MEMORY_PROMPT, MEMORY_PROMPT_VERSION, buildMemoryMessages } from "./memory";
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
  profile: PROFILE_PROMPT,
  plan: PLAN_PROMPT,
  memory: MEMORY_PROMPT,
} as const;
