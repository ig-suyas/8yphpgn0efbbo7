import { INTERVIEWER_PROMPT } from "./interviewer";
import { SCORER_PROMPT } from "./scorer";

export { INTERVIEWER_PROMPT, INTERVIEWER_PROMPT_VERSION, INTERVIEWER_TASKS, buildInterviewerMessages } from "./interviewer";
export type { InterviewerMode, InterviewerPromptInput } from "./interviewer";
export { SCORER_PROMPT, SCORER_PROMPT_VERSION, buildScorerMessages } from "./scorer";
export type { ScorerPromptInput } from "./scorer";
export { sha256, type PromptMeta } from "./template";

/** Version + hash of every prompt, for logging and audit. */
export const PROMPTS = {
  interviewer: INTERVIEWER_PROMPT,
  scorer: SCORER_PROMPT,
} as const;
