import type { LlmClient } from "./llm/LlmClient";
import {
  SCORER_PROMPT,
  buildScorerMessages,
  scorerEvidenceMessage,
  scorerRepairMessage,
} from "./prompts/scorer";
import { LIMITS, detectInjection, escapeDelimiters, filterVerbatim, sanitize, stripGraderInstructions, trimTranscript } from "./guard";
import { callValidated, validateWith, type Validation } from "./json";
import {
  QuestionSchema,
  ScorerOutputSchema,
  ScreeningError,
  ZERO_USAGE,
  addUsage,
  isTailoredQuestion,
  type CriterionScore,
  type Flag,
  type Question,
  type QuestionReport,
  type RubricCriterion,
  type ScorerOutput,
  type TranscriptTurn,
  type Usage,
} from "./types";

export interface ScoreQuestionInput {
  llm: LlmClient;
  model: string;
  /** Full question incl. rubric and key points. Its `level` is used. */
  question: Question;
  /** Turns for THIS question only. */
  transcript: TranscriptTurn[];
  /** Default 0. Clamped to 0..MAX_SCORER_TEMPERATURE so scoring stays near-deterministic. */
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
}

export interface ScoreQuestionResult {
  report: QuestionReport;
  /** Summed over every model call made for this question. */
  usage: Usage;
  /** Number of model calls (1 normally; up to 3 with repair/evidence retries). */
  calls: number;
}

export const MAX_SCORER_TEMPERATURE = 0.1;
const MAX_LIST_ITEMS = 5;
const MAX_ITEM_CHARS = 300;

/**
 * Score one question against its rubric. Server-side only.
 * The model returns criterion scores with evidence; aggregation happens in scoring.ts, never in the model.
 */
export async function scoreQuestion(input: ScoreQuestionInput): Promise<ScoreQuestionResult> {
  const parsedQuestion = QuestionSchema.safeParse(input.question);
  if (!parsedQuestion.success) {
    throw new ScreeningError("invalid_input", "Invalid question", { details: parsedQuestion.error.message });
  }
  const question = parsedQuestion.data;

  const flags: Flag[] = [];
  const transcript = input.transcript.map((t) => {
    if (t.role !== "candidate") return { ...t, text: sanitize(t.text, LIMITS.questionChars).text };
    const s = sanitize(t.text, LIMITS.answerChars);
    if (s.truncated) {
      flags.push({ type: "other", evidence: "", note: `Answer truncated to ${LIMITS.answerChars} characters before scoring.` });
    }
    return { ...t, text: s.text };
  });
  const trimmed = trimTranscript(transcript);
  for (const t of trimmed) if (t.role === "candidate") flags.push(...detectInjection(t.text));

  // Text that tries to instruct the scorer is cut in code: the model never reads it, so it cannot
  // move a score, and it can never be quoted as evidence.
  let removed = false;
  const promptTranscript = trimmed.map((t) => {
    if (t.role !== "candidate") return t;
    const s = stripGraderInstructions(t.text);
    removed ||= s.removed;
    return { ...t, text: s.text };
  });
  if (removed) flags.push({ type: "other", evidence: "", note: "Text addressed to the scorer was removed before scoring." });
  const candidateTexts = promptTranscript.filter((t) => t.role === "candidate").map((t) => t.text).filter(Boolean);

  // No answer (or nothing but instructions): nothing to score, no model call.
  if (candidateTexts.length === 0 || (removed && candidateTexts.join(" ").split(/\s+/).length < 3)) {
    const why = removed ? "Only instructions to the scorer; no technical answer." : "No answer given.";
    return {
      report: buildReport(question, input.model, zeroCriteria(question.rubric, why), [], [why], flags),
      usage: ZERO_USAGE,
      calls: 0,
    };
  }

  // Quotes may match the text as sent (delimiters escaped) or as typed.
  const sources = [...candidateTexts, ...candidateTexts.map(escapeDelimiters)];
  const request = {
    model: input.model,
    messages: buildScorerMessages({
      level: question.level,
      questionText: question.text,
      rubric: question.rubric,
      keyPoints: question.keyPoints,
      transcript: promptTranscript,
      tailored: isTailoredQuestion(question),
    }),
    json: true,
    temperature: Math.min(Math.max(input.temperature ?? 0, 0), MAX_SCORER_TEMPERATURE),
    maxTokens: input.maxTokens ?? 2048,
    signal: input.signal,
  };
  const validate = (text: string) => validateScorerOutput(text, question.rubric);

  // 1) First call + at most one repair retry; throws ScreeningError when still invalid.
  const first = await callValidated({ llm: input.llm, request, validate, repairMessage: scorerRepairMessage });
  let usage = first.usage;
  let calls = first.calls;
  let output = first.value;

  // 2) Evidence check; one retry if a scored criterion has no verbatim quote.
  let missing = criteriaMissingEvidence(output, sources);
  if (missing.length > 0) {
    try {
      const retry = await callValidated({
        llm: input.llm,
        request: { ...request, messages: [...first.messages, { role: "user", content: scorerEvidenceMessage(missing) }] },
        validate,
        repairMessage: scorerRepairMessage,
        maxRepairs: 0,
      });
      usage = addUsage(usage, retry.usage);
      calls += retry.calls;
      output = retry.value;
    } catch (e) {
      if (!(e instanceof ScreeningError)) throw e;
      usage = addUsage(usage, e.usage);
      calls += 1;
      // keep the first valid output
    }
    missing = criteriaMissingEvidence(output, sources);
  }

  // 3) Keep only verbatim evidence; cap unsupported scores at 1 and note it.
  const criteria: CriterionScore[] = output.criteria.map((c) => {
    const evidence = filterVerbatim(c.evidence, sources);
    if (c.score > 0 && evidence.length === 0) {
      const capped = Math.min(c.score, 1);
      flags.push({
        type: "other",
        evidence: "",
        note: `"${c.criterion}" was scored ${c.score} without a verifiable verbatim quote; capped at ${capped}.`,
      });
      return { ...c, score: capped, evidence };
    }
    return { ...c, evidence };
  });

  // Model flags are kept as observations; evidence must be verbatim or is blanked.
  for (const f of output.flags) {
    flags.push({ ...f, evidence: f.evidence && filterVerbatim([f.evidence], sources).length ? f.evidence.trim() : "" });
  }

  return {
    report: buildReport(question, input.model, criteria, output.strengths, output.gaps, flags),
    usage,
    calls,
  };
}

/** Schema check + every rubric criterion exactly once (names normalized to the rubric's). */
export function validateScorerOutput(text: string, rubric: RubricCriterion[]): Validation<ScorerOutput> {
  const v = validateWith(ScorerOutputSchema, text);
  if (!v.ok) return v;

  const byKey = new Map<string, CriterionScore>();
  for (const c of v.value.criteria) {
    const key = c.criterion.trim().toLowerCase();
    if (!byKey.has(key)) byKey.set(key, c);
  }
  const missing: string[] = [];
  const criteria: CriterionScore[] = [];
  for (const r of rubric) {
    const found = byKey.get(r.criterion.trim().toLowerCase());
    if (found) criteria.push({ ...found, criterion: r.criterion });
    else missing.push(r.criterion);
  }
  if (missing.length > 0) {
    return { ok: false, problems: `missing criteria: ${missing.map((m) => `"${m}"`).join(", ")}` };
  }
  return { ok: true, value: { ...v.value, criteria } };
}

function criteriaMissingEvidence(output: ScorerOutput, sources: string[]): string[] {
  return output.criteria
    .filter((c) => c.score > 0 && filterVerbatim(c.evidence, sources).length === 0)
    .map((c) => c.criterion);
}

function zeroCriteria(rubric: RubricCriterion[], rationale: string): CriterionScore[] {
  return rubric.map((r) => ({ criterion: r.criterion, score: 0, evidence: [], rationale }));
}

function cleanList(items: string[]): string[] {
  return items
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, MAX_LIST_ITEMS)
    .map((s) => (s.length > MAX_ITEM_CHARS ? `${s.slice(0, MAX_ITEM_CHARS)}…` : s));
}

function dedupeFlags(flags: Flag[]): Flag[] {
  const seen = new Set<string>();
  return flags.filter((f) => {
    const key = `${f.type}|${f.evidence}|${f.note}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function buildReport(
  question: Question,
  model: string,
  criteria: CriterionScore[],
  strengths: string[],
  gaps: string[],
  flags: Flag[],
): QuestionReport {
  return {
    questionId: question.id,
    criteria,
    strengths: cleanList(strengths),
    gaps: cleanList(gaps),
    flags: dedupeFlags(flags),
    promptVersion: SCORER_PROMPT.version,
    promptHash: SCORER_PROMPT.hash,
    model,
  };
}
