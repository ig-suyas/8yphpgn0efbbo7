// Public API of the ai-screening module. SERVER-SIDE ONLY (holds API keys, uses node:crypto).
// Depends only on zod and Node built-ins / fetch.

export * from "./types";

export type { ChatMessage, ChatRequest, ChatResponse, LlmClient, LlmErrorKind, StreamChunk } from "./llm/LlmClient";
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
  getQuestionById,
  pickQuestions,
  fillResumeTemplate,
  TrackFileSchema,
  RESUME_VALUE_CHARS,
  type BankSource,
  type QuestionBank,
  type ResumeValues,
} from "./bank";

export {
  nextTurn,
  quotesCandidate,
  BANNED_INTERVIEWER_WORDS,
  CLARIFY_FALLBACK,
  MAX_MESSAGE_WORDS,
  type NextTurnInput,
  type NextTurnResult,
} from "./interviewer";
export {
  planProbe,
  ProbePlanSchema,
  PROBE_INTENTS,
  PROBE_PHRASE_CHARS,
  type ProbeIntent,
  type ProbePlan,
  type PlanProbeInput,
  type PlanProbeResult,
} from "./probe";
export {
  extractProfile,
  CandidateProfileSchema,
  EMPTY_PROFILE,
  PROFILE_SUMMARY_MAX_WORDS,
  MAX_PROFILE_PROJECTS,
  type CandidateProfile,
  type ExtractProfileInput,
  type ExtractProfileResult,
} from "./profile";
export {
  planQuestions,
  profileText,
  generatedQuestionId,
  isGeneratedQuestionId,
  GeneratedQuestionSchema,
  DELIVERY_CRITERION,
  SENSITIVE_TOPIC,
  type PlanQuestionsInput,
  type PlanQuestionsResult,
} from "./plan";
export { writeMemoryNote, MEMORY_NOTE_CHARS, type WriteMemoryNoteInput, type WriteMemoryNoteResult } from "./memory";
export {
  extractResumeClaims,
  MAX_RESUME_CLAIMS,
  type ResumeClaim,
  type ExtractResumeClaimsInput,
  type ExtractResumeClaimsResult,
} from "./resume";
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
export {
  runBrain,
  parseBrainOutput,
  guardSentence,
  createFieldReader,
  createSentenceSplitter,
  BrainOutputSchema,
  BrainSignalsSchema,
  MAX_SAY_WORDS,
  MAX_BRIDGE_WORDS,
  type BrainInput,
  type BrainResult,
  type BrainOutput,
  type BrainSignals,
  type GuardContext,
} from "./brain";
export {
  BRAIN_PROMPT,
  BRAIN_DECISIONS,
  ANSWER_QUALITIES,
  FOLLOW_UP_DECISIONS,
  type AnswerQuality,
  type BrainDecision,
  type BrainMode,
  type BrainStage,
} from "./prompts/brain";
export {
  BANNED_PHRASES,
  bannedPhrase,
  leaksKeyPoint,
  opener,
  phrases,
  questionCount,
  repeatedPhrase,
  unspeakable,
  wordCount as styleWordCount,
  quotesCandidate as quotesCandidateText,
} from "./style";
