import type { LlmClient } from "./llm/LlmClient";
import { INTERVIEWER_PROMPT, buildInterviewerMessages, type InterviewerMode } from "./prompts/interviewer";
import { LIMITS, detectInjection, sanitize, trimTranscript } from "./guard";
import { callValidated, validateWith } from "./json";
import {
  InterviewerOutputSchema,
  ScreeningError,
  ZERO_USAGE,
  type Flag,
  type Level,
  type Question,
  type Track,
  type TranscriptTurn,
  type Usage,
} from "./types";

export interface NextTurnInput {
  llm: LlmClient;
  model: string;
  track: Track;
  level: Level;
  /** Only `text` and `maxFollowUps` are used. Rubric, key points and follow-ups never reach the model. */
  question: Pick<Question, "text" | "maxFollowUps">;
  /** Turns for the current question only. Empty means "ask the question". */
  transcript: TranscriptTurn[];
  /** Introduce the AI interviewer before asking (first question of the interview). */
  isFirstQuestion?: boolean;
  /** Optional resume text for resume-based questions. Untrusted; sanitized, capped and wrapped as data. */
  resumeText?: string;
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
}

export interface NextTurnResult {
  message: string;
  action: "ask" | "follow_up" | "close";
  /** True when the interviewer is done with this question; move to the next one. */
  done: boolean;
  followUpsUsed: number;
  followUpsLeft: number;
  /** Heuristic flags on the latest candidate turn. Informational only. */
  flags: Flag[];
  usage: Usage;
  promptVersion: string;
  promptHash: string;
  model: string;
  /** True when the model output was unusable and a fixed fallback message was used. */
  fallback: boolean;
}

const CLOSE_FALLBACK = "Thanks, that's helpful. Let's move on.";
const MAX_MESSAGE_CHARS = 1000;

/** Produce the interviewer's next message for the current question. Server-side only. */
export async function nextTurn(input: NextTurnInput): Promise<NextTurnResult> {
  const transcript = input.transcript.map((t) => ({
    ...t,
    text: sanitize(t.text, t.role === "candidate" ? LIMITS.answerChars : LIMITS.questionChars).text,
  }));
  const interviewerTurns = transcript.filter((t) => t.role === "interviewer").length;
  const last = transcript[transcript.length - 1];

  if (interviewerTurns > 0 && last?.role !== "candidate") {
    throw new ScreeningError("invalid_input", "Waiting for the candidate's answer; last turn is the interviewer's.");
  }

  const maxFollowUps = Math.max(0, input.question.maxFollowUps ?? 2);
  const followUpsUsed = Math.max(0, interviewerTurns - 1);
  const followUpsLeft = Math.max(0, maxFollowUps - followUpsUsed);

  const mode: InterviewerMode =
    interviewerTurns === 0 ? (input.isFirstQuestion ? "intro" : "ask") : followUpsLeft > 0 ? "followUpOrClose" : "close";

  const resumeText = input.resumeText ? sanitize(input.resumeText, LIMITS.resumeChars).text : undefined;
  const flags = [
    ...(last?.role === "candidate" ? detectInjection(last.text) : []),
    ...(resumeText ? detectInjection(resumeText) : []),
  ];
  const questionText = sanitize(input.question.text, LIMITS.questionChars).text;

  const messages = buildInterviewerMessages({
    track: input.track,
    level: input.level,
    questionText,
    followUpsLeft,
    transcript: trimTranscript(transcript),
    mode,
    resumeText,
  });

  let action: NextTurnResult["action"];
  let message: string;
  let usage: Usage = ZERO_USAGE;
  let fallback = false;

  try {
    const res = await callValidated({
      llm: input.llm,
      request: {
        model: input.model,
        messages,
        json: true,
        temperature: input.temperature ?? 0.6,
        maxTokens: input.maxTokens ?? 512,
        signal: input.signal,
      },
      validate: (text) => validateWith(InterviewerOutputSchema, text),
      repairMessage: (p) =>
        `Your reply was not valid (${p}). Reply with JSON only: {"action":"ask"|"follow_up"|"close","message":"<text>"}`,
    });
    usage = res.usage;
    action = res.value.action;
    message = res.value.message.trim();
  } catch (e) {
    if (!(e instanceof ScreeningError)) throw e;
    usage = e.usage;
    fallback = true;
    action = mode === "intro" || mode === "ask" ? "ask" : "close";
    message = action === "ask" ? questionText : CLOSE_FALLBACK;
  }

  // Code, not the model, enforces the flow.
  if (mode === "intro" || mode === "ask") action = "ask";
  else if (mode === "close") action = "close";
  else if (action === "ask") action = "follow_up";

  if (mode === "intro" && !/\bAI\b/.test(message)) message = `Hi, I'm an AI interviewer. ${message}`;
  if (message.length > MAX_MESSAGE_CHARS) message = `${message.slice(0, MAX_MESSAGE_CHARS).trimEnd()}…`;

  const usedAfter = action === "follow_up" ? followUpsUsed + 1 : followUpsUsed;
  return {
    message,
    action,
    done: action === "close",
    followUpsUsed: usedAfter,
    followUpsLeft: Math.max(0, maxFollowUps - usedAfter),
    flags,
    usage,
    promptVersion: INTERVIEWER_PROMPT.version,
    promptHash: INTERVIEWER_PROMPT.hash,
    model: input.model,
    fallback,
  };
}
