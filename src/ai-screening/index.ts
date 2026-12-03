// Public API of the ai-screening module. SERVER-SIDE ONLY (holds API keys, uses node:crypto).
// Depends only on zod and Node built-ins / fetch.

export * from "./types";

export type { ChatMessage, ChatRequest, ChatResponse, LlmClient, LlmErrorKind } from "./llm/LlmClient";
export { LlmError } from "./llm/LlmClient";
export { createGroqClient, parseRetryAfter, type GroqClient, type GroqConfig } from "./llm/groq";
export { MockLlmClient } from "./llm/mock";

export { PROMPTS, INTERVIEWER_PROMPT, SCORER_PROMPT, sha256, type PromptMeta } from "./prompts";

export {
  LIMITS,
  sanitize,
  escapeDelimiters,
  wrapCandidateData,
  detectInjection,
  isVerbatimQuote,
  filterVerbatim,
  normalizeForMatch,
} from "./guard";

export {
  loadBank,
  getTrack,
  listTracks,
  getQuestions,
  pickQuestions,
  fillResumeTemplate,
  TrackFileSchema,
  RESUME_VALUE_CHARS,
  type BankSource,
  type QuestionBank,
  type ResumeValues,
} from "./bank";

export { nextTurn, type NextTurnInput, type NextTurnResult } from "./interviewer";
export { scoreQuestion, type ScoreQuestionInput, type ScoreQuestionResult } from "./scorer";
export {
  applyOverrides,
  computeQuestionScore,
  computeOverallScore,
  scoreInterview,
  MAX_CRITERION_SCORE,
  type CriterionResult,
  type QuestionScore,
  type OverallScore,
} from "./scoring";
