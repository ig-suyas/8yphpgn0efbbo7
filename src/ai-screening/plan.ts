import { z } from "zod";
import type { LlmClient } from "./llm/LlmClient";
import { PLAN_PROMPT, buildPlanMessages, planRepairMessage } from "./prompts/plan";
import { LIMITS, detectInjection, sanitize } from "./guard";
import { callValidated, validateWith } from "./json";
import { containsUrl, unsafeToAsk } from "./safety";
import type { CandidateProfile } from "./profile";
import { QuestionSchema, ScreeningError, type Level, type Question, type Track, type Usage } from "./types";

/** Rubric items must never grade delivery. */
export const DELIVERY_CRITERION = /\b(accent|grammar|grammatical|fluen\w*|pronunciation|spelling|vocabulary|articulat\w*|eloquen\w*|confiden\w*|communication style)\b/i;
/** Topics a generated question must never ask about. */
export const SENSITIVE_TOPIC =
  /\b(your (age|birthday|family|spouse|wife|husband|children|kids|religion|faith|health|disabilit\w*|salary|pay|address|phone|email|nationality|ethnicity|race|gender|politic\w*|visa|pregnan\w*)|how old are you|where (do|did) you live|married|religio\w*|political|medical (condition|history)|sexual)\b/i;

const MAX_QUESTION_WORDS = 70;

const GeneratedCriterionSchema = z.object({
  criterion: z.string().trim().min(1).max(80),
  description: z.string().trim().min(1).max(300),
  weight: z.number().positive().max(10),
});

/** One generated question as the model must return it (the code adds id, track, level and maxFollowUps). */
export const GeneratedQuestionSchema = z.object({
  text: z.string().trim().min(10).max(600),
  rubric: z.array(GeneratedCriterionSchema).min(3).max(4),
  keyPoints: z.array(z.string().trim().min(1).max(200)).min(4).max(6),
  followUps: z.array(z.string().trim().min(1).max(300)).min(2).max(3),
});

const PlanOutputSchema = z.object({ questions: z.array(GeneratedQuestionSchema).min(1).max(8) });

export interface PlanQuestionsInput {
  llm: LlmClient;
  /** Use the chat model (GROQ_MODEL_CHAT). */
  model: string;
  track: Pick<Track, "id" | "title">;
  level: Level;
  profile: CandidateProfile;
  resumeClaims?: string[];
  /** How many questions to write (default 4). */
  count?: number;
  /** Used for ids: gen-<interviewId>-<n>. */
  interviewId: string;
  signal?: AbortSignal;
}

export interface PlanQuestionsResult {
  /** Valid questions in the bank's Question schema. May be fewer than `count` if some were dropped. */
  questions: Question[];
  /** Items dropped by the safety checks. */
  dropped: number;
  usage: Usage;
  promptVersion: string;
  promptHash: string;
}

export const generatedQuestionId = (interviewId: string, n: number) => `gen-${interviewId}-${n}`;
export const isGeneratedQuestionId = (id: string) => id.startsWith("gen-");

/**
 * Hidden call that writes tailored questions about the candidate's stack and projects.
 * One model call (no repair); the caller retries once and then falls back to bank questions.
 * Throws ScreeningError("invalid_output") when the output is invalid or every item was dropped.
 */
export async function planQuestions(input: PlanQuestionsInput): Promise<PlanQuestionsResult> {
  const count = Math.min(Math.max(1, input.count ?? 4), 8);
  const res = await callValidated({
    llm: input.llm,
    request: {
      model: input.model,
      messages: buildPlanMessages({
        trackTitle: input.track.title,
        level: input.level,
        count,
        profileText: profileText(input.profile),
        resumeClaims: (input.resumeClaims ?? []).map((c) => sanitize(c, 300).text).filter(Boolean).slice(0, 5),
      }),
      json: true,
      temperature: 0.4,
      maxTokens: 2400,
      signal: input.signal,
    },
    validate: (text) => validateWith(PlanOutputSchema, text),
    repairMessage: planRepairMessage,
    maxRepairs: 0,
  });

  const questions: Question[] = [];
  let dropped = 0;
  for (const item of res.value.questions) {
    if (questions.length >= count) break;
    const q = toQuestion(item, input, questions.length + 1);
    if (q) questions.push(q);
    else dropped += 1;
  }
  if (questions.length === 0) {
    throw new ScreeningError("invalid_output", "Every generated question failed the safety checks", { usage: res.usage });
  }
  return { questions, dropped, usage: res.usage, promptVersion: PLAN_PROMPT.version, promptHash: PLAN_PROMPT.hash };
}

function toQuestion(item: z.infer<typeof GeneratedQuestionSchema>, input: PlanQuestionsInput, n: number): Question | null {
  const clean = (s: string, max: number) => sanitize(s, max).text.replace(/[{}<>]/g, "").replace(/\s+/g, " ").trim();
  const text = clean(item.text, LIMITS.questionChars);
  const rubric = item.rubric.map((r) => ({
    criterion: clean(r.criterion, 80),
    description: clean(r.description, 300),
    weight: r.weight,
  }));
  const keyPoints = item.keyPoints.map((k) => clean(k, 200)).filter(Boolean);
  const followUps = item.followUps.map((f) => clean(f, 300)).filter(Boolean);
  const all = [text, ...followUps, ...keyPoints, ...rubric.flatMap((r) => [r.criterion, r.description])];

  if (text.split(/\s+/).length > MAX_QUESTION_WORDS) return null;
  if (all.some((s) => detectInjection(s).length > 0 || containsUrl(s))) return null;
  // What the candidate hears: no addresses, no talk of the machinery, no requests for secrets or personal data.
  if ([text, ...followUps].some((s) => unsafeToAsk(s) !== null)) return null;
  if ([text, ...followUps].some((s) => SENSITIVE_TOPIC.test(s))) return null;
  if (rubric.some((r) => DELIVERY_CRITERION.test(`${r.criterion} ${r.description}`))) return null;
  const names = rubric.map((r) => r.criterion.toLowerCase());
  if (new Set(names).size !== names.length) return null;

  const parsed = QuestionSchema.safeParse({
    id: generatedQuestionId(input.interviewId, n),
    trackId: input.track.id,
    level: input.level,
    text,
    rubric,
    keyPoints,
    followUps,
    maxFollowUps: 2,
    requiresResume: false,
  });
  if (!parsed.success || keyPoints.length < 4 || followUps.length < 2 || rubric.length < 3) return null;
  return parsed.data;
}

/** Profile as plain lines for prompts. */
export function profileText(p: CandidateProfile): string {
  const lines = [
    p.stack.length ? `Stack: ${p.stack.join(", ")}` : "",
    p.yearsExperience !== null ? `Years of experience: ${p.yearsExperience}` : "",
    ...p.projects.map((x) => `Project: ${x}`),
    p.summary ? `Summary: ${p.summary}` : "",
  ];
  return lines.filter(Boolean).join("\n");
}
