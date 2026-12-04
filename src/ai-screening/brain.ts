// The conversation brain: one streamed LLM call per candidate turn. It classifies the latest answer,
// picks one move and writes what the interviewer says. The "say" text is extracted while the JSON
// streams and handed out sentence by sentence (after per-sentence style guards), so speech can start on
// the first sentence. Code, not the model, enforces the allowed moves and the style rules.
import { z } from "zod";
import type { LlmClient } from "./llm/LlmClient";
import { LIMITS, detectInjection, sanitize, trimTranscript } from "./guard";
import { asksForPrivateData, containsUrl } from "./safety";
import {
  ANSWER_QUALITIES,
  BRAIN_DECISIONS,
  BRAIN_PROMPT,
  buildBrainMessages,
  type AnswerQuality,
  type BrainDecision,
  type BrainMode,
  type BrainStage,
} from "./prompts/brain";
import { bannedPhrase, CLAIMS_HUMAN, leaksKeyPoint, NERVES_TALK, opener, questionCount, quotesCandidate, REASSURANCE, repeatedPhrase, SCORING_TALK, SPEAKS_FOR_COMPANY, unspeakable, wordCount } from "./style";
import { ZERO_USAGE, type Flag, type Level, type Track, type TranscriptTurn, type Usage } from "./types";

export const BrainSignalsSchema = z.object({
  nervous: z.boolean().default(false),
  claim: z.string().max(200).nullable().default(null),
  hostile: z.boolean().default(false),
  distress: z.boolean().default(false),
  injection: z.boolean().default(false),
  sensitive: z.boolean().default(false),
});
export type BrainSignals = z.infer<typeof BrainSignalsSchema>;

export const BrainOutputSchema = z.object({
  understood: z.boolean().catch(true).default(true),
  answer_quality: z.enum(ANSWER_QUALITIES).catch("partial"),
  signals: BrainSignalsSchema.catch({ nervous: false, claim: null, hostile: false, distress: false, injection: false, sensitive: false }),
  decision: z.enum(BRAIN_DECISIONS),
  reason: z.string().max(400).catch(""),
  say: z.string().max(2000),
});
export type BrainOutput = z.infer<typeof BrainOutputSchema>;

/** Spoken-text budget for "say" (the appended next question is not counted). */
export const MAX_SAY_WORDS = 45;
/** A move_on bridge is at most this long; longer bridges are cut to their first sentence. */
export const MAX_BRIDGE_WORDS = 14;

export interface BrainInput {
  llm: LlmClient;
  model: string;
  track: Pick<Track, "title">;
  level: Level;
  stage: BrainStage;
  mode?: BrainMode;
  questionText: string;
  keyPoints: string[];
  criteria: string[];
  nextQuestion: string | null;
  /** The current / next question was prepared from the candidate's own words (sent as data). */
  tailored?: boolean;
  nextTailored?: boolean;
  followUpsUsed: number;
  followUpBudget: number;
  budgetNote: string;
  difficulty: number;
  comfortAllowed: boolean;
  allowed: BrainDecision[];
  /** Last interviewer messages (oldest first), for the no-repeat rule. */
  recent: string[];
  /** Profile + earlier-answer notes as plain lines (untrusted). */
  context?: string;
  /** This question's turns (candidate text untrusted). */
  transcript: TranscriptTurn[];
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
  /** Retries on rate limits and server errors (default: the client's). 0 fails fast, to fail over to another model. */
  maxRetries?: number;
  /** Called with each accepted sentence of "say", in order, as soon as it is complete. */
  onSentence?: (sentence: string) => void;
  /** Clock for the timings (tests). */
  now?: () => number;
}

export interface BrainResult {
  ok: boolean;
  /** The model's output (decision may be overridden by the caller when not allowed). */
  output: BrainOutput | null;
  decision: BrainDecision | null;
  /** Accepted sentences of "say", in order (already emitted through onSentence). */
  sentences: string[];
  /** Why sentences were dropped (style guard), for the admin and the simulation checks. */
  dropped: { sentence: string; why: string }[];
  /** Heuristic injection flags on the latest candidate turn. */
  flags: Flag[];
  usage: Usage;
  timings: { firstTokenMs: number | null; firstSentenceMs: number | null; totalMs: number };
  promptVersion: string;
  promptHash: string;
  model: string;
  /** Why the call is unusable when ok is false. */
  failure?: "llm_error" | "invalid_output" | "not_allowed" | "empty";
}

// ---------- Incremental JSON field reader ----------

/**
 * Reads `"decision"` and the `"say"` string value out of a JSON object while it streams in.
 * Tolerates any key order; decodes JSON string escapes; never throws.
 */
export function createFieldReader() {
  let buf = "";
  let decision: string | null = null;
  let sayStart = -1;
  let sayPos = -1;
  let sayDone = false;
  let say = "";

  function decode(from: number): void {
    let i = from;
    while (i < buf.length) {
      const c = buf[i];
      if (c === "\\") {
        if (i + 1 >= buf.length) break;
        const e = buf[i + 1];
        if (e === "u") {
          if (i + 6 > buf.length) break;
          const code = parseInt(buf.slice(i + 2, i + 6), 16);
          if (!Number.isNaN(code)) say += String.fromCharCode(code);
          i += 6;
          continue;
        }
        say += e === "n" ? "\n" : e === "t" ? " " : e === "r" ? "" : e;
        i += 2;
        continue;
      }
      if (c === '"') {
        sayDone = true;
        i += 1;
        break;
      }
      say += c;
      i += 1;
    }
    sayPos = i;
  }

  return {
    push(text: string) {
      buf += text;
      if (decision === null) {
        const m = /"decision"\s*:\s*"([a-z_]+)"/.exec(buf);
        if (m) decision = m[1];
      }
      if (sayStart < 0) {
        const m = /"say"\s*:\s*"/.exec(buf);
        if (m) {
          sayStart = m.index + m[0].length;
          sayPos = sayStart;
        }
      }
      if (sayStart >= 0 && !sayDone) decode(sayPos);
    },
    get decision() {
      return decision;
    },
    get say() {
      return say;
    },
    get sayDone() {
      return sayDone;
    },
    get text() {
      return buf;
    },
  };
}

// ---------- Sentences ----------

/** Pulls complete sentences out of growing text (end punctuation, then a space and a capital, digit or quote). */
export function createSentenceSplitter() {
  let pending = "";
  const boundary = /([.!?]+["'’”)]*)\s+(?=["'‘“(]?[A-Z0-9])/;
  return {
    /** Add text; returns the sentences completed by it. */
    push(text: string): string[] {
      pending += text;
      const out: string[] = [];
      for (;;) {
        const m = boundary.exec(pending);
        if (!m) break;
        const end = m.index + m[1].length;
        const s = pending.slice(0, end).replace(/\s+/g, " ").trim();
        pending = pending.slice(end).trimStart();
        if (s) out.push(s);
      }
      return out;
    },
    /** The rest, at the end of the stream. */
    flush(): string[] {
      const s = pending.replace(/\s+/g, " ").trim();
      pending = "";
      return s ? [s] : [];
    },
  };
}

// ---------- Guard ----------

export interface GuardContext {
  candidateTexts: string[];
  keyPoints: string[];
  recent: string[];
  /** move_on: the bridge never asks a question. */
  bridgeOnly: boolean;
  /** The decision being spoken (reassurance belongs to comfort-like moves only). */
  decision?: string | null;
  /** The question that comes next: never asked early as a follow-up. */
  nextQuestion?: string | null;
  /** The closing stage: what comes next is the closing line, not a question to keep back. */
  closing?: boolean;
}

/** Probing moves: no reassurance lines in these (comfort is its own move, at most once per two questions). */
const PROBES = new Set(["probe_gap", "ask_example", "dig_claim", "scenario", "redirect"]);
/** Consecutive words shared with the next question that count as asking it early. */
const NEXT_QUESTION_WINDOW = 5;

/**
 * Decide whether one sentence of "say" may be spoken, given what was already accepted.
 * Returns null when it is fine, else a short reason. A question is kept over a repeated phrase so the
 * candidate is never left without one.
 */
export function guardSentence(sentence: string, accepted: string[], ctx: GuardContext): string | null {
  const isQuestion = sentence.includes("?");
  const banned = bannedPhrase(sentence);
  if (banned) return `banned phrase "${banned}"`;
  if (containsUrl(sentence)) return "a web or email address";
  if (asksForPrivateData(sentence)) return "asks for a secret or personal data";
  if (unspeakable(sentence)) return "markdown or symbols";
  if (SCORING_TALK.test(sentence)) return "talks about scoring";
  if (CLAIMS_HUMAN.test(sentence)) return "claims to be human";
  if (NERVES_TALK.test(sentence)) return "remarks on nerves";
  if (SPEAKS_FOR_COMPANY.test(sentence)) return "speaks for the company";
  if (ctx.bridgeOnly && /thank/i.test(sentence) && /thank/i.test(ctx.nextQuestion ?? "")) return "thanks twice";
  if (ctx.decision && PROBES.has(ctx.decision) && REASSURANCE.test(sentence)) return "reassurance outside a comfort move";
  if (ctx.nextQuestion && !ctx.closing && ctx.decision !== "move_on" && quotesCandidate(sentence, [ctx.nextQuestion], NEXT_QUESTION_WINDOW)) return "asks the next question early";
  if (quotesCandidate(sentence, ctx.candidateTexts)) return "reads the candidate's words back";
  if (leaksKeyPoint(sentence, ctx.keyPoints)) return "hints at a reference point";
  if (isQuestion && (ctx.bridgeOnly || accepted.some((s) => s.includes("?")))) return "a second question";
  if (questionCount(sentence) > 1) return "more than one question";
  const total = accepted.reduce((n, s) => n + wordCount(s), 0) + wordCount(sentence);
  if (ctx.bridgeOnly && total > MAX_BRIDGE_WORDS) return "bridge too long";
  if (!isQuestion && total > MAX_SAY_WORDS) return "too long";
  if (!isQuestion) {
    const rep = repeatedPhrase(sentence, ctx.recent);
    if (rep) return `repeats "${rep}"`;
    if (accepted.length === 0 && opener(sentence) && ctx.recent.slice(-5).some((r) => opener(r) === opener(sentence))) return "same opener as a recent message";
  }
  return null;
}

// ---------- The call ----------

export async function runBrain(input: BrainInput): Promise<BrainResult> {
  const now = input.now ?? (() => performance.now());
  const t0 = now();
  const transcript = trimTranscript(
    input.transcript.map((t) => ({ ...t, text: sanitize(t.text, t.role === "candidate" ? LIMITS.answerChars : LIMITS.questionChars).text })),
  );
  const last = transcript[transcript.length - 1];
  const flags = last?.role === "candidate" ? detectInjection(last.text) : [];
  const messages = buildBrainMessages({
    track: input.track,
    level: input.level,
    stage: input.stage,
    mode: input.mode ?? "answer",
    questionText: sanitize(input.questionText, LIMITS.questionChars).text,
    keyPoints: input.keyPoints.map((k) => sanitize(k, 300).text),
    criteria: input.criteria.map((c) => sanitize(c, 120).text),
    nextQuestion: input.nextQuestion ? sanitize(input.nextQuestion, LIMITS.questionChars).text : null,
    tailored: input.tailored,
    nextTailored: input.nextTailored,
    followUpsUsed: input.followUpsUsed,
    followUpBudget: input.followUpBudget,
    budgetNote: input.budgetNote,
    difficulty: input.difficulty,
    comfortAllowed: input.comfortAllowed,
    allowed: input.allowed,
    recent: input.recent.map((r) => sanitize(r, 400).text),
    context: input.context ? sanitize(input.context, LIMITS.questionChars * 2).text : undefined,
    transcript,
  });

  const reader = createFieldReader();
  const splitter = createSentenceSplitter();
  const sentences: string[] = [];
  const dropped: { sentence: string; why: string }[] = [];
  const ctx: GuardContext = {
    candidateTexts: transcript.filter((t) => t.role === "candidate").map((t) => t.text),
    keyPoints: input.keyPoints,
    recent: input.recent,
    bridgeOnly: false,
    nextQuestion: input.nextQuestion,
    closing: input.stage === "closing",
  };
  let firstTokenMs: number | null = null;
  let firstSentenceMs: number | null = null;
  let usage: Usage = ZERO_USAGE;
  let allowedDecision: boolean | null = null;
  let consumed = 0;
  let stopped = false;

  const accept = (list: string[]) => {
    for (const s of list) {
      if (stopped) return;
      const why = guardSentence(s, sentences, ctx);
      if (why) {
        dropped.push({ sentence: s, why });
        // After a dropped question nothing more is said: the caller adds a fallback question.
        // After a made-up claim about the company, nothing more either: the caller says the honest fixed line.
        if (s.includes("?") || why === "speaks for the company") stopped = true;
        continue;
      }
      sentences.push(s);
      if (firstSentenceMs === null) firstSentenceMs = now() - t0;
      input.onSentence?.(s);
    }
  };

  /** Feed newly decoded "say" text once the decision is known and allowed. */
  const pump = (final: boolean) => {
    if (allowedDecision === null) {
      const d = reader.decision;
      if (d === null && !final) return;
      allowedDecision = d !== null && (input.allowed as string[]).includes(d);
      ctx.bridgeOnly = d === "move_on";
      ctx.decision = d;
    }
    if (!allowedDecision) return;
    const fresh = reader.say.slice(consumed);
    consumed = reader.say.length;
    if (fresh) accept(splitter.push(fresh));
    if (final || reader.sayDone) accept(splitter.flush());
  };

  const request = {
    model: input.model,
    messages,
    temperature: input.temperature ?? 0.6,
    maxTokens: input.maxTokens ?? 700,
    signal: input.signal,
    maxRetries: input.maxRetries,
  };
  const meta = { promptVersion: BRAIN_PROMPT.version, promptHash: BRAIN_PROMPT.hash, model: input.model };
  try {
    if (input.llm.stream) {
      const it = input.llm.stream(request);
      for (;;) {
        const step = await it.next();
        if (step.done) {
          usage = step.value ?? ZERO_USAGE;
          break;
        }
        if (firstTokenMs === null) firstTokenMs = now() - t0;
        reader.push(step.value.text);
        pump(false);
      }
    } else {
      const res = await input.llm.chat({ ...request, json: true });
      firstTokenMs = now() - t0;
      usage = res.usage;
      reader.push(res.text);
    }
    pump(true);
  } catch {
    return { ok: false, output: null, decision: null, sentences, dropped, flags, usage, timings: { firstTokenMs, firstSentenceMs, totalMs: now() - t0 }, ...meta, failure: "llm_error" };
  }

  const parsed = parseBrainOutput(reader.text);
  const decision = (parsed?.decision ?? (reader.decision as BrainDecision | null)) ?? null;
  const timings = { firstTokenMs, firstSentenceMs, totalMs: now() - t0 };
  if (!decision || !(BRAIN_DECISIONS as readonly string[]).includes(decision)) {
    return { ok: false, output: parsed, decision: null, sentences, dropped, flags, usage, timings, ...meta, failure: "invalid_output" };
  }
  if (!(input.allowed as string[]).includes(decision)) {
    return { ok: false, output: parsed, decision, sentences, dropped, flags, usage, timings, ...meta, failure: "not_allowed" };
  }
  if (sentences.length === 0 && decision !== "move_on") {
    return { ok: false, output: parsed, decision, sentences, dropped, flags, usage, timings, ...meta, failure: "empty" };
  }
  return { ok: true, output: parsed, decision, sentences, dropped, flags, usage, timings, ...meta };
}

/** Parse the brain's JSON (tolerates code fences and prose around it). Null when unusable. */
export function parseBrainOutput(text: string): BrainOutput | null {
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const r = BrainOutputSchema.safeParse(JSON.parse(cleaned.slice(start, end + 1)));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}

export type { AnswerQuality, BrainDecision, BrainStage, BrainMode };
