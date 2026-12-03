import type { LlmClient } from "./llm/LlmClient";
import { INTERVIEWER_PROMPT, buildInterviewerMessages, type InterviewerMode } from "./prompts/interviewer";
import type { CandidateProfile } from "./profile";
import { profileText } from "./plan";
import { LIMITS, detectInjection, normalizeForMatch, sanitize, trimTranscript } from "./guard";
import type { ProbePlan } from "./probe";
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
  /** Only `text` and `maxFollowUps` are used. Rubric and key points never reach the model. */
  question: Pick<Question, "text" | "maxFollowUps">;
  /** Turns for the current question only. Empty means "ask the question". */
  transcript: TranscriptTurn[];
  /** Introduce the AI interviewer before asking (first question of the interview). */
  isFirstQuestion?: boolean;
  /** Optional resume text for resume-based questions. Untrusted; sanitized, capped and wrapped as data. */
  resumeText?: string;
  /**
   * Result of the hidden gap check (`planProbe`). When given, the interviewer asks one follow-up
   * around the gap if `complete` is false and follow-ups remain, otherwise it closes the question.
   */
  probe?: ProbePlan;
  /** Unused bank follow-ups, passed as optional suggestions (followUp / simpler modes). */
  followUpSuggestions?: string[];
  /** Hidden profile from the intro. Untrusted (derived from candidate text); sent as data. */
  profile?: CandidateProfile | null;
  /** Hidden memory notes of earlier finished questions, oldest first. Untrusted; sent as data. */
  memoryNotes?: string[];
  /**
   * Follow-ups already asked for this question. Defaults to the number of interviewer turns minus one;
   * pass it when the transcript contains other interviewer turns (e.g. a re-ask).
   */
  followUpsUsed?: number;
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
}

export interface NextTurnResult {
  message: string;
  /** clarify = answered a question the candidate asked back (not a follow-up). */
  action: "ask" | "follow_up" | "clarify" | "close";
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

const CLOSE_FALLBACK = "Thank you. Let's move on.";
export const CLARIFY_FALLBACK = "Good question. Any reasonable assumption is fine, as long as you say it out loud. Go ahead whenever you're ready.";
/** Interviewer messages longer than this are replaced by the fallback. */
export const MAX_MESSAGE_WORDS = 60;
/** Words the interviewer must never use with a candidate. */
export const BANNED_INTERVIEWER_WORDS = /\b(wrong|incorrect|actually)\b/i;
/** A run of this many consecutive candidate words in a message counts as quoting them back. */
const QUOTE_WINDOW_WORDS = 8;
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
  const followUpsUsed = Math.max(0, input.followUpsUsed ?? interviewerTurns - 1);
  const followUpsLeft = Math.max(0, maxFollowUps - followUpsUsed);
  const suggestions = (input.followUpSuggestions ?? []).map((s) => sanitize(s, LIMITS.questionChars).text).filter(Boolean);

  const probe = input.probe;
  const mode: InterviewerMode =
    interviewerTurns === 0
      ? input.isFirstQuestion
        ? "intro"
        : "ask"
      : probe?.intent === "question"
        ? "clarify"
        : followUpsLeft === 0
          ? "close"
          : probe
            ? probe.intent === "dont_know"
              ? "simpler"
              : probe.complete
                ? "close"
                : "followUp"
            : "followUpOrClose";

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
    notes: probe ? { ...probe, suggestions } : undefined,
    context: {
      profile: input.profile ? sanitize(profileText(input.profile), LIMITS.questionChars).text || undefined : undefined,
      memoryNotes: (input.memoryNotes ?? []).map((n) => sanitize(n, 400).text).filter(Boolean).slice(-8),
    },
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
        `Your reply was not valid (${p}). Reply with JSON only: {"action":"ask"|"follow_up"|"clarify"|"close","message":"<text>"}`,
    });
    usage = res.usage;
    action = res.value.action;
    message = res.value.message.trim();
  } catch (e) {
    if (!(e instanceof ScreeningError)) throw e;
    usage = e.usage;
    ({ action, message } = fallbackFor(mode, questionText, suggestions));
    fallback = true;
  }

  // Code, not the model, enforces the flow.
  action = enforceAction(mode, action);

  // Candidate rules: no judgment words, never quote the candidate back, short spoken-style messages.
  const candidateTexts = transcript.filter((t) => t.role === "candidate").map((t) => t.text);
  const tooLong = mode !== "intro" && mode !== "ask" && wordCount(message) > MAX_MESSAGE_WORDS;
  if (!fallback && (BANNED_INTERVIEWER_WORDS.test(message) || quotesCandidate(message, candidateTexts) || tooLong)) {
    ({ action, message } = fallbackFor(mode, questionText, suggestions));
    action = enforceAction(mode, action);
    fallback = true;
  }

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

function enforceAction(mode: InterviewerMode, action: NextTurnResult["action"]): NextTurnResult["action"] {
  if (mode === "intro" || mode === "ask") return "ask";
  if (mode === "close") return "close";
  if (mode === "clarify") return "clarify";
  if (mode === "followUp") return "follow_up";
  if (mode === "simpler") return action === "close" ? "close" : "follow_up";
  return action === "ask" || action === "clarify" ? "follow_up" : action;
}

function fallbackFor(
  mode: InterviewerMode,
  questionText: string,
  suggestions: string[],
): { action: NextTurnResult["action"]; message: string } {
  if (mode === "intro" || mode === "ask") return { action: "ask", message: questionText };
  if (mode === "clarify") return { action: "clarify", message: CLARIFY_FALLBACK };
  if ((mode === "followUp" || mode === "simpler") && suggestions.length > 0) return { action: "follow_up", message: suggestions[0] };
  return { action: "close", message: CLOSE_FALLBACK };
}

const wordCount = (t: string) => t.trim().split(/\s+/).filter(Boolean).length;

/** True when `message` repeats a run of QUOTE_WINDOW_WORDS consecutive words from a candidate turn. */
export function quotesCandidate(message: string, candidateTexts: string[]): boolean {
  const words = (t: string) => normalizeForMatch(t).replace(/[^\p{L}\p{N}\s']/gu, " ").split(/\s+/).filter(Boolean);
  const msg = ` ${words(message).join(" ")} `;
  for (const text of candidateTexts) {
    const w = words(text);
    for (let i = 0; i + QUOTE_WINDOW_WORDS <= w.length; i++) {
      if (msg.includes(` ${w.slice(i, i + QUOTE_WINDOW_WORDS).join(" ")} `)) return true;
    }
  }
  return false;
}
