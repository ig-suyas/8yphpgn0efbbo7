// Interview flow (server-side only). Storage, the LLM and the clock are injected so the whole state
// machine is unit-tested with an in-memory repo, a scripted LLM and a fake clock.
//
// Stages: intro (not scored: stack and recent work, at most one follow-up) -> core (8 scored questions,
// bank and tailored interleaved) -> closing (the candidate's own questions, not scored) -> end.
// The interview is continuous: a refresh resumes the same question; idle beyond the limit ends it.
//
// Phase 8b: ONE brain call per candidate turn (`runBrain`) reads the answer and writes the reply. Its
// sentences are handed to `onSentence` as they are ready, so the route can stream them and the voice
// can start on the first one. Scoring, memory notes and the core plan run AFTER the reply (`deps.defer`,
// `after()` in the routes): the candidate never waits for them.
//
// Candidate-facing results are built only by `toCandidateTurn` / `endedTurn`, which parse through a
// strict schema: no scores, flags, rubric, key points, decisions, integrity signals or history.
//
// LLM calls per candidate turn: 1 on the reply path (the brain). In the background: profile + plan
// once (after the first intro answer), scorer + memory note per finished core question.
import { randomUUID } from "node:crypto";
import {
  EMPTY_PROFILE,
  SCORER_PROMPT,
  computeQuestionScore,
  extractProfile,
  extractResumeClaims,
  fillResumeTemplate,
  FOLLOW_UP_DECISIONS,
  getQuestionById,
  getTrack,
  isGeneratedQuestionId,
  isTailoredQuestion,
  pickQuestions,
  planQuestions,
  profileText,
  runBrain,
  scoreQuestion,
  writeMemoryNote,
  type BrainDecision,
  type BrainResult,
  type BrainStage,
  type CandidateProfile,
  type LlmClient,
  type Question,
  type TranscriptTurn,
} from "@/ai-screening";
import { deriveIntegrity, type InputMode, type RawSignals } from "@/lib/integrity";
import { splitSentences } from "@/lib/voice/text";
import { logEvent } from "@/server/log";
import { HttpError } from "@/server/http";
import {
  ANYTHING_ELSE_TEXT,
  HIRING_TEAM_TEXT,
  BOUNDARY_END_TEXT,
  BOUNDARY_TEXT,
  BANK_CORE_QUESTIONS,
  CANDIDATE_QUESTIONS_TEXT,
  CLARIFY_FALLBACK_TEXT,
  CLOSING_TEXT,
  CORE_QUESTIONS,
  CORE_START_BRIDGE,
  DEFAULT_TIMING,
  ENDED_TEXT,
  GENERATED_CORE_QUESTIONS,
  INTRO_FOLLOWUP_TEXT,
  INTRO_QUESTION_ID,
  INTRO_TEXT,
  PAUSE_END_TEXT,
  VAGUE_INTRO_WORDS,
  wrapUpBridge,
  bridge,
  classifyAnswer,
  didntCatchMessage,
  interleave,
  isIdle,
  momentMessage,
  pacing,
  pickBankQuestions,
  rephraseOpener,
  typedEmptyMessage,
  wordCount,
  type AnswerClass,
  type Pacing,
  type Timing,
} from "./flow";
import {
  adaptDifficulty,
  brainStateOf,
  comfortAllowed,
  followUpBudget,
  plannedEnd,
  shouldSkip,
  type BrainState,
  type ReplyTiming,
  type TurnMeta,
} from "./brain-state";
import { CandidateTurnSchema, type AnswerBody, type CandidateCurrent, type CandidateTurn, type StartBody } from "./public";
import {
  ActiveInterviewExistsError,
  type InterviewRecord,
  type InterviewRepo,
  type NewTurn,
  type ReportStatus,
  type ResumeClaimsData,
  type StateUpdate,
  type TurnKind,
  type TurnRecord,
} from "./repo";

export interface LlmDeps {
  client: LlmClient;
  chatModel: string;
  scoreModel: string;
  /** The conversation brain's model (GROQ_MODEL_BRAIN); defaults to the chat model. */
  brainModel?: string;
}

export interface ServiceDeps {
  repo: InterviewRepo;
  /** Lazy so a missing LLM config never blocks saving an answer. */
  llm: () => LlmDeps;
  /** Injected clock (tests). */
  now?: () => Date;
  newId?: () => string;
  /** Usage guard, checked before a new interview starts; throws when today's budget is used up. */
  assertCapacity?: () => Promise<void>;
  /** Logs short, content-free messages. Never receives candidate text. */
  log?: (message: string) => void;
  /** Pacing and idle limits; defaults to DEFAULT_TIMING. */
  timing?: Partial<Timing>;
  /**
   * Run work after the reply is sent (scoring, memory notes, the core plan). Routes pass Next's
   * `after()`. Without it, the work runs before `submitAnswer` returns (tests, scripts).
   */
  defer?: (task: () => Promise<void>) => void;
  /** Monotonic clock in ms for latency timings (tests). */
  perfNow?: () => number;
}

/** A report is marked failed after this many scoring attempts. */
export const MAX_REPORT_ATTEMPTS = 5;
/** Scoring tries per finished question (each try already includes one JSON repair). */
export const SCORE_TRIES_IN_REQUEST = 2;
/** planQuestions tries before falling back to bank questions (first try + one retry). */
export const PLAN_TRIES = 2;
/** Pseudo question id of the closing stage (the candidate's questions). Never scored. */
export const CLOSING_QUESTION_ID = "closing";
/** Candidate questions answered in the closing stage before the interviewer closes. */
export const MAX_CANDIDATE_QUESTIONS = 2;
const MIN_RESUME_WORDS = 20;
/** Interviewer messages the brain must not repeat phrases from. */
const RECENT_MESSAGES = 5;

const nowOf = (deps: ServiceDeps) => deps.now?.() ?? new Date();
const perfOf = (deps: ServiceDeps) => deps.perfNow ?? (() => performance.now());
const timingOf = (deps: ServiceDeps): Timing => ({ ...DEFAULT_TIMING, ...deps.timing });
const logOf = (deps: ServiceDeps) => deps.log ?? ((m: string) => logEvent("warn", "interview", m));
const errName = (e: unknown) => (e instanceof Error ? `${e.name}${"kind" in e ? `:${String(e.kind)}` : ""}` : typeof e);

function tryLlm(deps: ServiceDeps): LlmDeps | null {
  try {
    return deps.llm();
  } catch (e) {
    logOf(deps)(`llm unavailable: ${errName(e)}`);
    return null;
  }
}

const trackOf = (interview: Pick<InterviewRecord, "trackId">) =>
  getTrack(interview.trackId) ?? { id: interview.trackId, title: interview.trackId, description: "", enabled: true };

// ---------- Questions and transcript ----------

/** The unscored intro, shaped like a question so the shared helpers work. Never scored. */
function introQuestion(interview: Pick<InterviewRecord, "trackId" | "level">): Question {
  return {
    id: INTRO_QUESTION_ID,
    trackId: interview.trackId,
    level: interview.level,
    text: INTRO_TEXT,
    rubric: [{ criterion: "Not scored", description: "Intro", weight: 0 }],
    keyPoints: [],
    followUps: [INTRO_FOLLOWUP_TEXT],
    maxFollowUps: 1,
    requiresResume: false,
  };
}

function closingQuestion(interview: Pick<InterviewRecord, "trackId" | "level">): Question {
  return {
    id: CLOSING_QUESTION_ID,
    trackId: interview.trackId,
    level: interview.level,
    text: CANDIDATE_QUESTIONS_TEXT,
    rubric: [{ criterion: "Not scored", description: "Candidate questions", weight: 0 }],
    keyPoints: [],
    followUps: [],
    maxFollowUps: MAX_CANDIDATE_QUESTIONS,
    requiresResume: false,
  };
}

/** The question for this interview: intro, closing, a tailored question, or a bank question (resume templates filled). */
export function resolveQuestion(
  interview: Pick<InterviewRecord, "resumeClaims" | "generatedQuestions" | "trackId" | "level">,
  questionId: string,
): Question {
  if (questionId === INTRO_QUESTION_ID) return introQuestion(interview);
  if (questionId === CLOSING_QUESTION_ID) return closingQuestion(interview);
  if (isGeneratedQuestionId(questionId)) {
    const q = interview.generatedQuestions?.find((g) => g.id === questionId);
    if (!q) throw new Error("Unknown generated question id in interview");
    return structuredClone(q);
  }
  const question = getQuestionById(questionId);
  if (!question) throw new Error("Unknown question id in interview");
  if (!question.requiresResume) return question;
  return fillResumeTemplate(question, interview.resumeClaims?.fills[questionId] ?? {});
}

/** Turns of one question for the scorer and memory note: no clarification exchanges, plain question text. */
export function scoringTranscript(question: Question, questionTurns: TurnRecord[]): TranscriptTurn[] {
  return questionTurns
    .filter((t) => t.kind !== "clarification")
    .map((t) => ({
      role: t.role,
      text: t.role === "interviewer" && t.kind === "main" ? question.text : t.text,
      at: t.createdAt.toISOString(),
    }));
}

/** The question's turns as the brain reads them (clarifications included, so it knows what was said). */
function brainTranscript(question: Question, questionTurns: TurnRecord[]): TranscriptTurn[] {
  return questionTurns.map((t) => ({
    role: t.role,
    text: t.role === "interviewer" && t.kind === "main" ? question.text : t.text,
    at: t.createdAt.toISOString(),
  }));
}

/** The question or follow-up the candidate is currently answering (ignores clarifications). */
function currentPrompt(question: Question, questionTurns: TurnRecord[]): string {
  for (let i = questionTurns.length - 1; i >= 0; i--) {
    const t = questionTurns[i];
    if (t.role !== "interviewer") continue;
    if (t.kind === "main") return question.text;
    if (t.kind === "followup" || t.kind === "reask") return t.text;
  }
  return question.text;
}

/** The last interviewer message that shows what to answer (skips "take your time" style messages). */
function lastPromptTurn(turns: TurnRecord[]): TurnRecord | undefined {
  for (let i = turns.length - 1; i >= 0; i--) {
    if (turns[i].role === "interviewer" && turns[i].kind !== "clarification") return turns[i];
  }
  return turns.findLast((t) => t.role === "interviewer");
}

const currentQuestionId = (i: InterviewRecord) =>
  i.stage === "intro" ? INTRO_QUESTION_ID : i.stage === "closing" ? CLOSING_QUESTION_ID : i.questionIds[i.currentIndex];

/** Memory notes of the finished questions, in asking order. */
function earlierNotes(interview: InterviewRecord): string[] {
  return interview.questionIds
    .slice(0, interview.stage === "closing" ? interview.questionIds.length : interview.currentIndex)
    .map((id) => interview.memoryNotes[id])
    .filter((n): n is string => typeof n === "string" && n.length > 0);
}

// ---------- Candidate view ----------

function progressOf(interview: InterviewRecord, questionId: string | null) {
  const total = Math.max(1, interview.questionIds.length || CORE_QUESTIONS);
  if (questionId === null || questionId === CLOSING_QUESTION_ID) return { current: total, total };
  if (questionId === INTRO_QUESTION_ID) return { current: 0, total };
  const index = interview.questionIds.indexOf(questionId);
  return { current: Math.min(Math.max(index + 1, 1), total), total };
}

export function toCandidateTurn(interview: InterviewRecord, message: string, questionId: string | null): CandidateTurn {
  const done = questionId === null;
  return CandidateTurnSchema.parse({
    interviewId: interview.id,
    status: done ? (interview.status === "abandoned" ? "abandoned" : "completed") : interview.status,
    message,
    progress: progressOf(interview, questionId),
    done,
  });
}

/** The calm end screen for an interview that was abandoned after being idle too long. */
export function endedTurn(interview: InterviewRecord): CandidateTurn {
  const p = progressOf(interview, currentQuestionId(interview) ?? null);
  return CandidateTurnSchema.parse({ interviewId: interview.id, status: "abandoned", message: ENDED_TEXT, progress: p, done: true });
}

async function currentView(repo: InterviewRepo, interview: InterviewRecord): Promise<CandidateTurn> {
  const prompt = lastPromptTurn(await repo.listTurns(interview.id));
  if (!prompt) throw new Error("Interview has no interviewer turn");
  return toCandidateTurn(interview, prompt.text, prompt.questionId);
}

// ---------- Ownership and idle rule ----------

/** Load an interview the user owns. Someone else's interview looks the same as a missing one. */
export async function loadOwned(repo: InterviewRepo, userId: string, interviewId: string): Promise<InterviewRecord> {
  const interview = await repo.getInterview(interviewId);
  if (!interview || interview.userId !== userId) throw new HttpError(404, "not_found", "Interview not found.");
  return interview;
}

/** Lazy idle rule: an in_progress interview idle past the limit becomes abandoned. Returns the fresh record. */
async function applyIdleRule(deps: ServiceDeps, interview: InterviewRecord): Promise<InterviewRecord> {
  if (interview.status !== "in_progress") return interview;
  const now = nowOf(deps);
  if (!isIdle(interview.lastActivityAt, now, timingOf(deps))) return interview;
  const updated = await deps.repo.setStatus(interview.id, ["in_progress"], "abandoned", now);
  logOf(deps)("interview abandoned after inactivity");
  return updated ?? (await deps.repo.getInterview(interview.id)) ?? interview;
}

/**
 * For admin queries (phase 5): mark every interview idle past the limit as abandoned before listing.
 * Returns how many changed.
 */
export async function expireIdleInterviews(deps: ServiceDeps): Promise<number> {
  const now = nowOf(deps);
  return deps.repo.abandonIdle(new Date(now.getTime() - timingOf(deps).inactivityLimitMs), now);
}

const endedError = () => new HttpError(409, "interview_ended", ENDED_TEXT);

// ---------- Start ----------

export async function startInterview(deps: ServiceDeps, userId: string, body: StartBody): Promise<CandidateTurn> {
  const { repo } = deps;
  const track = getTrack(body.trackId);
  if (!track || !track.enabled) throw new HttpError(422, "invalid_track", "That interview track is not available.");
  const existing = await repo.findActiveInterview(userId);
  if (existing && (await applyIdleRule(deps, existing)).status === "in_progress") {
    throw new HttpError(409, "active_interview", "You already have an interview in progress.", "Continue it from the interview page.");
  }
  // After the active-interview check: an interview already under way is never stopped by the budget.
  await deps.assertCapacity?.();

  const id = deps.newId?.() ?? randomUUID();
  const resumeText = (body.resumeText ?? "").trim();
  let resumeClaims: ResumeClaimsData | null = null;

  if (track.id === "resume") {
    // Required for the resume round: its templates are filled from the claims.
    if (wordCount(resumeText) < MIN_RESUME_WORDS) {
      throw new HttpError(422, "resume_required", "Please paste your resume text to start this round.", "A few lines about your work is enough.");
    }
    const claims = await readResumeClaims(deps, resumeText);
    if (claims === null) {
      throw new HttpError(503, "resume_unavailable", "We couldn't read your resume just now.", "Please try again in a moment.");
    }
    if (claims.length === 0) {
      throw new HttpError(422, "resume_no_claims", "We couldn't find specific work to ask about.", "Please add a little more detail about projects you worked on.");
    }
    resumeClaims = { claims, fills: {} };
  } else if (wordCount(resumeText) >= MIN_RESUME_WORDS) {
    // Optional extra context for every other track. Best effort: a failure never blocks the start.
    const claims = await readResumeClaims(deps, resumeText);
    if (claims?.length) resumeClaims = { claims, fills: {} };
  }

  const firstTurn: NewTurn = {
    interviewId: id,
    questionId: INTRO_QUESTION_ID,
    role: "interviewer",
    kind: "main",
    text: INTRO_TEXT,
    idempotencyKey: null,
    replyToTurnId: null,
    meta: { decision: "intro", reason: "Opening: says it is an AI, how the session works, then an easy question about their stack.", source: "fixed" },
  };
  let interview: InterviewRecord;
  try {
    interview = await repo.createInterview(
      {
        id,
        userId,
        trackId: track.id,
        level: body.level,
        status: "in_progress",
        stage: "intro",
        questionIds: [],
        currentIndex: 0,
        followupsUsed: 0,
        resumeClaims,
      },
      firstTurn,
      nowOf(deps),
    );
  } catch (e) {
    if (e instanceof ActiveInterviewExistsError) {
      throw new HttpError(409, "active_interview", "You already have an interview in progress.", "Continue it from the interview page.");
    }
    throw e;
  }
  return toCandidateTurn(interview, firstTurn.text, INTRO_QUESTION_ID);
}

/** Resume claims, or null when the LLM was unavailable or failed. Raw resume text is never stored. */
async function readResumeClaims(deps: ServiceDeps, text: string): Promise<ResumeClaimsData["claims"] | null> {
  const llm = tryLlm(deps);
  if (!llm) return null;
  try {
    return (await extractResumeClaims({ llm: llm.client, model: llm.chatModel, resumeText: text })).claims;
  } catch (e) {
    logOf(deps)(`resume claims failed: ${errName(e)}`);
    return null;
  }
}

// ---------- Current ----------

/**
 * The user's in-progress interview at the same question, so a refresh or reconnect resumes in place.
 * Also the keep-alive: the interview page calls it while the candidate is typing or talking.
 * An interview idle past the limit is ended here, and the calm end screen is returned once.
 */
export async function getCurrentInterview(deps: ServiceDeps, userId: string): Promise<CandidateCurrent> {
  const active = await deps.repo.findActiveInterview(userId);
  if (!active) return { interview: null };
  const checked = await applyIdleRule(deps, active);
  if (checked.status === "abandoned") return { interview: endedTurn(checked) };
  if (checked.status !== "in_progress") return { interview: null };
  await deps.repo.touch(checked.id, nowOf(deps));
  return { interview: await currentView(deps.repo, checked) };
}

// ---------- Leave ----------

/**
 * The candidate left the call (the quiet "Leave" control, after a confirm). The interview is marked
 * abandoned, exactly like the idle rule; finished questions keep their scores. Idempotent.
 */
export async function leaveInterview(deps: ServiceDeps, userId: string, interviewId: string): Promise<CandidateTurn> {
  const interview = await loadOwned(deps.repo, userId, interviewId);
  if (interview.status !== "in_progress") return endedTurn(interview);
  const now = nowOf(deps);
  const updated = (await deps.repo.setStatus(interview.id, ["in_progress"], "abandoned", now)) ?? (await deps.repo.getInterview(interview.id)) ?? interview;
  logOf(deps)("interview left by the candidate");
  return endedTurn(updated);
}

// ---------- Answer ----------

export interface SubmitOptions {
  /** Which route received the answer (server-decided, never from the client). Default "text". */
  inputMode?: InputMode;
  /**
   * Each sentence of the reply as soon as it is ready, in order (before the reply is saved). The
   * streaming routes forward them so speech can start on the first sentence.
   */
  onSentence?: SentenceHandler;
  /** Client-measured latency of the previous reply (admin-only, advisory). */
  replyTiming?: ReplyTiming;
  /** Speech-to-text time for this answer (ms), for the admin latency view. */
  sttMs?: number;
  /** perfNow() when the request arrived. */
  receivedAt?: number;
}

/** The raw signals to store: the client's, with the server-decided input mode. */
function storedSignals(signals: RawSignals | undefined, inputMode: InputMode, serverAnswerMs: number | null): RawSignals | null {
  if (signals) return { ...signals, inputMode };
  if (inputMode === "text") return null;
  // A voice answer without client data still records that it was spoken (admin transcript label).
  return { answerMs: serverAnswerMs ?? 0, focusLostCount: 0, focusLostMs: 0, focusEvents: [], pasteCount: 0, pastedChars: 0, typedChars: 0, inputMode };
}

/** Receives each reply sentence as soon as it is ready. `slow`: say it a little slower (a rephrase). */
export type SentenceHandler = (sentence: string, hint?: { slow?: boolean }) => void;

/** Collects the reply sentence by sentence and hands each one out at once. */
class ReplyBuilder {
  readonly sentences: string[] = [];
  firstAt: number | null = null;
  /** Sentences added from now on are spoken slightly slower (the rephrase after "can you repeat?"). */
  slow = false;
  constructor(
    private readonly emit: SentenceHandler | undefined,
    private readonly t0: number,
    private readonly perf: () => number,
  ) {}
  /** A sentence that is already final (from the brain). */
  add(sentence: string) {
    this.sentences.push(sentence);
    if (this.firstAt === null) this.firstAt = this.perf() - this.t0;
    this.emit?.(sentence, this.slow ? { slow: true } : undefined);
  }
  /** Fixed text, split exactly like the voice splits it. */
  say(text: string) {
    for (const s of splitSentences(text)) this.add(s);
  }
  get text() {
    return this.sentences.join(" ");
  }
  get hasQuestion() {
    return this.sentences.some((s) => s.includes("?"));
  }
}

interface Outcome {
  kind: TurnKind;
  questionId: string | null;
  update: StateUpdate;
  meta: TurnMeta;
  /** Score the current core question after the reply. */
  scoreAfter: boolean;
}

/** Everything a step needs. */
interface Ctx {
  deps: ServiceDeps;
  interview: InterviewRecord;
  question: Question;
  questionTurns: TurnRecord[];
  allTurns: TurnRecord[];
  cls: AnswerClass;
  pace: Pacing;
  inputMode: InputMode;
  reply: ReplyBuilder;
  state: BrainState;
  now: Date;
  later: (task: () => Promise<void>) => void;
}

/**
 * Save an answer and produce the interviewer's reply. Text answers (POST .../answer) and voice answers
 * (POST .../answer-audio, after speech-to-text) share this exact pipeline: save, brain, scoring,
 * idempotency and retry.
 */
export async function submitAnswer(
  deps: ServiceDeps,
  userId: string,
  interviewId: string,
  body: AnswerBody,
  options: SubmitOptions = {},
): Promise<CandidateTurn> {
  const inputMode: InputMode = options.inputMode ?? "text";
  const perf = perfOf(deps);
  const t0 = options.receivedAt ?? perf();
  const { repo } = deps;
  const now = nowOf(deps);
  let interview = await loadOwned(repo, userId, interviewId);

  // Idempotency: a repeated key returns the same reply and never adds a turn.
  let candidateTurn = await repo.findTurnByKey(interviewId, body.idempotencyKey);
  if (candidateTurn) {
    const reply = await repo.findReply(candidateTurn.id);
    if (reply) {
      for (const s of splitSentences(reply.text)) options.onSentence?.(s);
      return toCandidateTurn(interview, reply.text, reply.questionId);
    }
  }

  interview = await applyIdleRule(deps, interview);
  if (interview.status === "abandoned") throw endedError();
  if (interview.status !== "in_progress") throw new HttpError(409, "interview_finished", "This interview has finished.");

  const questionId = currentQuestionId(interview);
  const question = resolveQuestion(interview, questionId);
  const allTurns = await repo.listTurns(interviewId);
  const questionTurns = allTurns.filter((t) => t.questionId === questionId);

  if (candidateTurn) {
    // Retry of a saved answer whose reply was never written (e.g. the server failed mid-way).
    if (candidateTurn.questionId !== questionId) {
      throw new HttpError(409, "stale_answer", "This answer was already handled.", "Reload the page to see the current question.");
    }
  } else {
    // The client's latency for the reply it just heard belongs to that interviewer turn (admin-only).
    const lastInterviewer = allTurns.findLast((t) => t.role === "interviewer");
    const replyTiming = options.replyTiming ?? body.replyTiming;
    if (replyTiming && lastInterviewer) {
      await repo.mergeTurnMeta(lastInterviewer.id, { client: replyTiming }).catch(() => {});
    }
    // Save the answer first, so it is never lost even if everything after this fails.
    const cls = classifyAnswer(body.text);
    const answering = lastPromptTurn(questionTurns);
    const kind: TurnKind = cls === "answer" ? (answering?.kind === "clarification" ? "main" : (answering?.kind ?? "main")) : "clarification";
    const promptAt = questionTurns.findLast((t) => t.role === "interviewer")?.createdAt ?? null;
    // Admin-only, advisory. Stored apart from the turn record the flow and scoring read.
    const serverAnswerMs = promptAt ? Math.max(0, now.getTime() - promptAt.getTime()) : null;
    const signals = storedSignals(body.signals, inputMode, serverAnswerMs);
    const integrity = {
      signals,
      integrity: deriveIntegrity({ signals, answerChars: body.text.length, serverAnswerMs, inputMode }),
    };
    const inserted = await repo.insertCandidateTurn(
      { interviewId, questionId, role: "candidate", kind, text: body.text, idempotencyKey: body.idempotencyKey, replyToTurnId: null },
      now,
      integrity,
    );
    if (!inserted) {
      const existing = await repo.findTurnByKey(interviewId, body.idempotencyKey);
      const reply = existing && (await repo.findReply(existing.id));
      if (reply) {
        for (const s of splitSentences(reply.text)) options.onSentence?.(s);
        return toCandidateTurn(interview, reply.text, reply.questionId);
      }
      throw new HttpError(409, "answer_in_progress", "Your answer is still being processed.", "Please try again in a moment.");
    }
    candidateTurn = inserted;
    questionTurns.push(inserted);
    allTurns.push(inserted);
  }

  const tasks: (() => Promise<void>)[] = [];
  const later = (task: () => Promise<void>) => (deps.defer ? deps.defer(task) : tasks.push(task));
  const questionStart = questionTurns.find((t) => t.role === "interviewer")?.createdAt ?? interview.startedAt;
  const ctx: Ctx = {
    deps,
    interview,
    question,
    questionTurns,
    allTurns,
    cls: classifyAnswer(candidateTurn.text),
    pace: pacing(now, interview.startedAt, questionStart, timingOf(deps)),
    inputMode,
    reply: new ReplyBuilder(options.onSentence, t0, perf),
    state: brainStateOf(interview.brainState),
    now,
    later,
  };

  const outcome = interview.stage === "intro" ? await introStep(ctx) : interview.stage === "closing" ? await closingStep(ctx) : await coreStep(ctx);
  outcome.meta.server = { ...outcome.meta.server, sttMs: options.sttMs, firstSentenceMs: ctx.reply.firstAt, totalMs: perf() - t0 };

  const committed = await repo.commitReply({
    interviewId,
    expected: { status: interview.status, stage: interview.stage, currentIndex: interview.currentIndex, followupsUsed: interview.followupsUsed },
    update: { ...outcome.update, brainState: outcome.update.brainState ?? ctx.state },
    reply: {
      interviewId,
      role: "interviewer",
      idempotencyKey: null,
      replyToTurnId: candidateTurn.id,
      questionId: outcome.questionId,
      kind: outcome.kind,
      text: ctx.reply.text,
      meta: outcome.meta,
    },
    now,
  });
  if (!committed) {
    const existing = await repo.findReply(candidateTurn.id);
    if (existing) return toCandidateTurn((await repo.getInterview(interviewId)) ?? interview, existing.text, existing.questionId);
    throw new HttpError(409, "conflict", "The interview moved on.", "Reload the page to see the current question.");
  }

  // The core question is finished: score it and write its memory note, after the reply. Neither
  // throws; a scoring failure leaves a pending_retry report, a note failure just skips the note.
  if (outcome.scoreAfter) {
    const transcript = scoringTranscript(question, questionTurns);
    later(async () => {
      await Promise.all([
        scoreAndStore(deps, interviewId, question, transcript, 0, SCORE_TRIES_IN_REQUEST),
        writeNoteAndStore(deps, interviewId, question, transcript),
      ]);
    });
  }
  for (const task of tasks) await task();
  return toCandidateTurn(committed.interview, committed.reply.text, committed.reply.questionId);
}

// ---------- Fixed repairs (no model needed) ----------

/** "Give me a moment", an empty answer: one short fixed line. Null when the answer needs the brain. */
function fixedRepair(c: Ctx, prompt: string): Outcome | null {
  const base = { kind: "clarification" as const, questionId: c.question.id, update: {}, scoreAfter: false };
  if (c.cls === "moment") {
    c.reply.say(momentMessage(prompt, c.inputMode === "voice"));
    return { ...base, meta: { decision: "moment", reason: "The candidate asked for a moment: wait quietly, no penalty.", source: "fixed" } };
  }
  if (c.cls === "empty") {
    // Earlier empty answers on this question (the current one is already saved) rotate the line.
    const misses = c.questionTurns.filter((t) => t.role === "candidate" && classifyAnswer(t.text) === "empty").length - 1;
    c.reply.say(c.inputMode === "voice" ? didntCatchMessage(misses) : typedEmptyMessage(prompt));
    return { ...base, meta: { decision: "repair", reason: "Nothing came through: asked again without mentioning transcription.", source: "fixed" } };
  }
  return null;
}

/** "Can you repeat that?": a varied opener at once, then the prompt in different, simpler words. */
async function rephrase(c: Ctx, stage: BrainStage, prompt: string): Promise<Outcome> {
  const n = c.state.repairs;
  c.state.repairs = n + 1;
  c.reply.say(rephraseOpener(n));
  c.reply.slow = true;
  const res = await brain(c, { stage, mode: "rephrase", questionText: prompt, allowed: ["repair"], nextQuestion: null, used: 0, budget: 0, note: "" });
  const meta = brainMeta(res, "Asked to repeat: rephrased in simpler words.");
  if (!res?.ok || !c.reply.hasQuestion) {
    // The model was unavailable: say the prompt itself after the opener.
    if (!c.reply.hasQuestion) c.reply.say(prompt);
    meta.source = res?.ok ? "brain" : "fallback";
  }
  return { kind: "clarification", questionId: c.question.id, update: {}, meta: { ...meta, decision: "repair" }, scoreAfter: false };
}

// ---------- The brain call ----------

interface BrainArgs {
  stage: BrainStage;
  mode?: "answer" | "rephrase";
  questionText: string;
  allowed: BrainDecision[];
  nextQuestion: string | null;
  /** The next question was prepared from the candidate's own words. */
  nextTailored?: boolean;
  used: number;
  budget: number;
  note: string;
  comfort?: boolean;
}

/** One brain call for this turn; its accepted sentences go straight into the reply. Null without an LLM. */
async function brain(c: Ctx, a: BrainArgs): Promise<BrainResult | null> {
  const llm = tryLlm(c.deps);
  if (!llm) return null;
  const isScored = c.question.id !== INTRO_QUESTION_ID && c.question.id !== CLOSING_QUESTION_ID;
  const profile = c.interview.candidateProfile ? profileText(c.interview.candidateProfile) : "";
  const notes = earlierNotes(c.interview);
  const context = [profile ? `Profile:\n${profile}` : "", notes.length ? `Earlier answers:\n${notes.map((n) => `- ${n}`).join("\n")}` : ""].filter(Boolean).join("\n");
  const recent = c.allTurns
    .filter((t) => t.role === "interviewer")
    .slice(-RECENT_MESSAGES)
    .map((t) => t.text);
  const primary = llm.brainModel ?? llm.chatModel;
  // A separate brain model gets one fast try: if it is rate-limited or down before saying anything,
  // the chat model (its own rate-limit bucket) answers at once instead of the candidate waiting
  // through retry backoff.
  const failover = primary !== llm.chatModel;
  const run = (model: string, maxRetries?: number) => runBrain({
    llm: llm.client,
    model,
    maxRetries,
    track: trackOf(c.interview),
    level: c.interview.level,
    stage: a.stage,
    mode: a.mode ?? "answer",
    questionText: a.questionText,
    keyPoints: isScored ? c.question.keyPoints : [],
    criteria: isScored ? c.question.rubric.map((r) => r.criterion) : [],
    nextQuestion: a.nextQuestion,
    tailored: isTailoredQuestion(c.question),
    nextTailored: a.nextTailored,
    followUpsUsed: a.used,
    followUpBudget: a.budget,
    budgetNote: a.note,
    difficulty: c.state.difficulty,
    comfortAllowed: a.comfort ?? false,
    allowed: a.allowed,
    recent,
    context: context || undefined,
    transcript: brainTranscript(c.question, c.questionTurns),
    onSentence: (s) => c.reply.add(s),
  });
  let res = await run(primary, failover ? 0 : undefined);
  if (failover && !res.ok && res.failure === "llm_error" && res.sentences.length === 0) {
    logOf(c.deps)("brain model unavailable, using the chat model");
    res = await run(llm.chatModel);
  }
  if (!res.ok) logOf(c.deps)(`brain fell back: ${res.failure}`);
  return res;
}

/**
 * The move to act on: the brain's decision when it was usable, also when every sentence was filtered
 * out by the style guard (the code then supplies fixed words). Null when the model failed.
 */
function decisionOf(res: BrainResult | null): BrainDecision | null {
  if (!res) return null;
  if (res.ok || res.failure === "empty") return res.decision;
  return null;
}

function brainMeta(res: BrainResult | null, fallbackReason: string): TurnMeta {
  if (!res) return { reason: fallbackReason, source: "fallback" };
  const out = res.output;
  return {
    decision: res.decision ?? undefined,
    reason: out?.reason?.trim() || fallbackReason,
    quality: out?.answer_quality,
    nervous: out?.signals.nervous,
    claim: out?.signals.claim ?? null,
    source: res.ok ? "brain" : "fallback",
    said: res.sentences.join(" "),
    dropped: res.dropped.length ? res.dropped : undefined,
    server: {
      brainFirstTokenMs: res.timings.firstTokenMs,
      brainFirstSentenceMs: res.timings.firstSentenceMs,
      brainTotalMs: res.timings.totalMs,
      model: res.model,
      promptVersion: res.promptVersion,
    },
  };
}

/** Record what the brain noticed (advisory, admin-only; never changes scores). */
function noteSignals(c: Ctx, res: BrainResult | null, comfortUsed: boolean, index: number) {
  const out = res?.output;
  if (!out) return;
  const at = c.now.toISOString();
  const qid = c.question.id;
  if (out.signals.nervous) {
    c.state.notes.push({ at, questionId: qid, kind: "comfort", note: comfortUsed ? "Nervousness cues: offered one calm line and an easier angle." : "Nervousness cues noticed; no comfort line (one per two questions)." });
  }
  if (out.signals.injection || (res?.flags.length ?? 0) > 0) c.state.notes.push({ at, questionId: qid, kind: "injection", note: "Instruction-like text in the answer was treated as data and not obeyed." });
  if (out.signals.sensitive) c.state.notes.push({ at, questionId: qid, kind: "sensitive", note: "A personal detail came up; acknowledged without probing." });
  const q = out.answer_quality;
  c.state.qualities[qid] = [...(c.state.qualities[qid] ?? []), q];
  if (index >= 0) {
    const before = c.state.difficulty;
    const after = adaptDifficulty(before, q);
    if (after !== before) {
      c.state.difficulty = after;
      c.state.notes.push({ at, questionId: qid, kind: "adaptation", note: `Follow-up difficulty ${after > before ? "raised" : "eased"} (${before} to ${after}) after a ${q.replace("_", " ")} answer.` });
    }
  }
  if (comfortUsed) c.state.lastComfortIndex = index;
  if (out.signals.claim && index >= 0 && !c.state.claims.includes(qid)) c.state.claims.push(qid);
  if (out.signals.nervous && index >= 0 && !c.state.nervous.includes(qid)) c.state.nervous.push(qid);
}

const FOLLOW_UPS = FOLLOW_UP_DECISIONS as readonly string[];

/** A spoken answer this long is rambling (about a minute and a half of talk). */
export const LONG_ANSWER_WORDS = 180;

/**
 * The simulation showed long answers running into the soft cap with no redirect. Spec 5.2: for a
 * rambling answer, sum up in one short line and ask the one thing that matters.
 */
function longAnswerNote(c: Ctx, note: string): string {
  const last = c.questionTurns.findLast((t) => t.role === "candidate");
  if (!last || wordCount(last.text) < LONG_ANSWER_WORDS) return note;
  return `${note} Their last answer was very long: if you follow up, use "redirect" (sum up their main point in a few words, then ask the one thing that matters).`;
}

// ---------- Intro ----------

async function introStep(c: Ctx): Promise<Outcome> {
  const { interview } = c;
  if (c.pace.hardStop) return endInterview(c, "closing", CLOSING_TEXT, "Time is up: closed the interview.");
  const prompt = currentPrompt(c.question, c.questionTurns);
  if (c.cls === "repeat") return rephrase(c, "intro", prompt);
  const fixed = fixedRepair(c, prompt);
  if (fixed) return fixed;

  // The first real intro answer: plan the core in the background while the conversation goes on.
  if (interview.questionIds.length === 0) c.later(() => planInBackground(c.deps, interview.id));

  const used = interview.followupsUsed;
  const followUpOk = used < 1;
  const allowed: BrainDecision[] = followUpOk
    ? ["dig_claim", "ask_example", "simpler", "comfort", "redirect", "clarify", "boundary", "pause", "move_on"]
    : ["clarify", "boundary", "pause", "move_on"];
  const comfort = comfortAllowed(c.state, -1);
  const res = await brain(c, {
    stage: "intro",
    questionText: prompt,
    allowed,
    nextQuestion: "(the first technical question, added automatically)",
    used,
    budget: 1,
    note: followUpOk ? "One follow-up on their recent work is fine." : "Move on to the first technical question now.",
    comfort,
  });
  const decision = decisionOf(res);
  noteSignals(c, res, decision === "comfort", -1);
  const meta = { ...brainMeta(res, "Intro"), budget: { used, budget: 1, note: "intro" } };

  if (decision === "boundary" || decision === "pause") return boundaryOrPause(c, decision, meta);
  if (decision === "clarify" && c.reply.sentences.length) return { kind: "clarification", questionId: c.question.id, update: {}, meta, scoreAfter: false };
  if (decision && FOLLOW_UPS.includes(decision) && followUpOk) {
    if (!c.reply.hasQuestion) c.reply.say(INTRO_FOLLOWUP_TEXT);
    return { kind: "followup", questionId: c.question.id, update: { followupsUsed: used + 1 }, meta, scoreAfter: false };
  }
  if (decision !== "move_on") {
    // The model was unusable: a fixed follow-up for a thin answer, else on to the core.
    const words = c.questionTurns.filter((t) => t.role === "candidate" && t.kind !== "clarification").reduce((n, t) => n + wordCount(t.text), 0);
    if (followUpOk && words < VAGUE_INTRO_WORDS && c.reply.sentences.length === 0) {
      c.reply.say(INTRO_FOLLOWUP_TEXT);
      return { kind: "followup", questionId: c.question.id, update: { followupsUsed: used + 1 }, meta: { ...meta, decision: "ask_example", source: "fallback", reason: "Intro answer was short: asked for one recent project." }, scoreAfter: false };
    }
  }
  return startCore(c, meta);
}

/** Close the intro: the plan (made in the background, or now) and the first core question. */
async function startCore(c: Ctx, meta: TurnMeta): Promise<Outcome> {
  if (c.reply.sentences.length === 0) c.reply.say(CORE_START_BRIDGE);
  const plan = await ensurePlan(c.deps, c.interview);
  if (plan.questions.length === 0) {
    c.reply.say(CLOSING_TEXT);
    return { kind: "main", questionId: null, update: { status: "completed", finishedAt: c.now, candidateProfile: plan.profile }, meta: { ...meta, decision: "closing" }, scoreAfter: false };
  }
  const first = plan.questions[0];
  c.reply.say(first.text);
  return {
    kind: "main",
    questionId: first.id,
    update: {
      stage: "core",
      questionIds: plan.questions.map((q) => q.id),
      currentIndex: 0,
      followupsUsed: 0,
      candidateProfile: plan.profile,
      generatedQuestions: plan.generated,
      resumeClaims: plan.resumeClaims,
    },
    meta: { ...meta, decision: "move_on", reason: meta.reason && meta.source === "brain" ? meta.reason : "Intro done: first technical question." },
    scoreAfter: false,
  };
}

// ---------- Core ----------

async function coreStep(c: Ctx): Promise<Outcome> {
  const { interview, question } = c;
  if (c.pace.hardStop) return endInterview(c, "closing", CLOSING_TEXT, "Time is up: closed the interview.", true);
  const prompt = currentPrompt(question, c.questionTurns);
  if (c.cls === "repeat") return rephrase(c, "core", prompt);
  const fixed = fixedRepair(c, prompt);
  if (fixed) return fixed;

  // Past the soft cap: wrap up politely after this answer and move on (no model call).
  if (c.pace.softCap) return closeQuestion(c, wrapUpBridge(interview.currentIndex), { decision: "wrap_up", reason: "The question ran long: moved on without more follow-ups.", source: "fixed" });

  const index = interview.currentIndex;
  const used = interview.followupsUsed;
  const elapsedMs = c.now.getTime() - interview.startedAt.getTime();
  const qualities = c.state.qualities[question.id] ?? [];
  const budget = followUpBudget({
    elapsedMs,
    index,
    total: interview.questionIds.length,
    wrapUpAfterMs: timingOf(c.deps).wrapUpAfterMs,
    used,
    qualities,
    claim: c.state.claims.includes(question.id),
    nervous: c.state.nervous.includes(question.id),
  });
  const simplerUsed = c.questionTurns.some((t) => t.role === "interviewer" && t.kind === "reask");
  const canFollow = used < budget.budget;
  const comfort = comfortAllowed(c.state, index);
  const allowed: BrainDecision[] = [
    ...(canFollow ? (["probe_gap", "ask_example", "dig_claim", "scenario", "redirect"] as BrainDecision[]) : []),
    ...(canFollow && !simplerUsed ? (["simpler"] as BrainDecision[]) : []),
    ...(canFollow && comfort ? (["comfort"] as BrainDecision[]) : []),
    "clarify",
    "boundary",
    "pause",
    "move_on",
  ];
  const next = upcoming(c);
  const res = await brain(c, {
    stage: "core",
    questionText: prompt,
    allowed,
    nextQuestion: next.text,
    nextTailored: isTailoredId(c.interview.questionIds[next.index]),
    used,
    budget: budget.budget,
    note: longAnswerNote(c, budget.note),
    comfort,
  });
  const decision = decisionOf(res);
  noteSignals(c, res, decision === "comfort", index);
  const meta: TurnMeta = { ...brainMeta(res, "Fallback"), difficulty: c.state.difficulty, budget: { used, budget: budget.budget, note: budget.note } };

  if (decision === "boundary" || decision === "pause") return boundaryOrPause(c, decision, meta);
  if (decision === "clarify") {
    if (!c.reply.sentences.length) c.reply.say(CLARIFY_FALLBACK_TEXT);
    return { kind: "clarification", questionId: question.id, update: {}, meta, scoreAfter: false };
  }
  if (decision && FOLLOW_UPS.includes(decision) && canFollow) {
    if (!c.reply.hasQuestion) {
      // The question sentence was dropped by the style guard: use a bank follow-up, else move on.
      const unused = question.followUps.slice(used);
      if (!unused.length) return closeQuestion(c, null, meta);
      c.reply.say(unused[0]);
      meta.source = "fallback";
    }
    return { kind: decision === "simpler" ? "reask" : "followup", questionId: question.id, update: { followupsUsed: used + 1 }, meta, scoreAfter: false };
  }
  if (decision === "move_on") return closeQuestion(c, c.reply.sentences.length ? null : bridge(index), meta);

  // The model was unusable (or chose a move that is not allowed now).
  const unused = question.followUps.slice(used);
  if (canFollow && unused.length && c.reply.sentences.length === 0 && res?.failure !== "not_allowed") {
    c.reply.say(unused[0]);
    return { kind: "followup", questionId: question.id, update: { followupsUsed: used + 1 }, meta: { ...meta, decision: "probe_gap", source: "fallback", reason: "Model unavailable: used the next bank follow-up." }, scoreAfter: false };
  }
  return closeQuestion(c, c.reply.sentences.length ? null : bridge(index), { ...meta, decision: "move_on", source: "fallback", reason: meta.reason === "Fallback" ? "Follow-up budget used: moved on." : meta.reason });
}

/** Was this core question prepared from the candidate's own words? */
const isTailoredId = (id: string | undefined) => !!id && isTailoredQuestion({ id, requiresResume: getQuestionById(id)?.requiresResume ?? false });

/** The next core question (skipping a tailored one when the skill is clearly shown and time is short), or the closing. */
function upcoming(c: Ctx): { index: number; text: string; skipped: string[] } {
  const { interview } = c;
  const ids = interview.questionIds;
  const elapsedMs = c.now.getTime() - interview.startedAt.getTime();
  const wrapUpAfterMs = timingOf(c.deps).wrapUpAfterMs;
  if (c.pace.wrapUp) return { index: ids.length, text: CANDIDATE_QUESTIONS_TEXT, skipped: [] };
  const strongTexts = Object.entries(c.state.qualities)
    .filter(([, qs]) => qs.includes("strong"))
    .map(([id]) => (id === c.question.id ? c.question.text : safeText(interview, id)))
    .filter(Boolean);
  const skipped: string[] = [];
  let i = interview.currentIndex + 1;
  while (i < ids.length) {
    const nextText = safeText(interview, ids[i]);
    const askedCount = interview.currentIndex + 1 - c.state.skipped.length - skipped.length;
    const behindMs = elapsedMs - plannedEnd(interview.currentIndex, ids.length, wrapUpAfterMs);
    if (!shouldSkip({ nextId: ids[i], nextText, behindMs, askedCount, remainingAfter: ids.length - i - 1, strongTexts })) break;
    skipped.push(ids[i]);
    i += 1;
  }
  return i < ids.length ? { index: i, text: safeText(interview, ids[i]), skipped } : { index: ids.length, text: CANDIDATE_QUESTIONS_TEXT, skipped };
}

function safeText(interview: InterviewRecord, id: string): string {
  try {
    return resolveQuestion(interview, id).text;
  } catch {
    return "";
  }
}

/** Finish the current core question: the next question, or the candidate's questions. */
function closeQuestion(c: Ctx, lead: string | null, meta: TurnMeta): Outcome {
  const next = upcoming(c);
  if (lead) c.reply.say(lead);
  if (next.skipped.length) {
    c.state.skipped.push(...next.skipped);
    c.state.notes.push({ at: c.now.toISOString(), questionId: c.question.id, kind: "skip", note: `Skipped ${next.skipped.length} tailored question(s): the skill was already clearly shown and time was short.` });
  }
  if (next.index >= c.interview.questionIds.length) {
    c.reply.say(CANDIDATE_QUESTIONS_TEXT);
    return {
      kind: "main",
      questionId: CLOSING_QUESTION_ID,
      update: { stage: "closing", followupsUsed: 0, currentIndex: c.interview.currentIndex },
      meta: { ...meta, decision: meta.decision ?? "move_on", reason: meta.reason },
      scoreAfter: true,
    };
  }
  const nextQ = resolveQuestion(c.interview, c.interview.questionIds[next.index]);
  c.reply.say(nextQ.text);
  return { kind: "main", questionId: nextQ.id, update: { currentIndex: next.index, followupsUsed: 0 }, meta, scoreAfter: true };
}

// ---------- Closing: the candidate's questions ----------

async function closingStep(c: Ctx): Promise<Outcome> {
  if (c.pace.hardStop) return endInterview(c, "closing", CLOSING_TEXT, "Time is up: closed the interview.");
  const prompt = currentPrompt(c.question, c.questionTurns);
  if (c.cls === "repeat") return rephrase(c, "closing", prompt);
  const fixed = fixedRepair(c, prompt);
  if (fixed) return fixed;
  const used = c.interview.followupsUsed;
  const canAnswer = used < MAX_CANDIDATE_QUESTIONS;
  const res = await brain(c, {
    stage: "closing",
    questionText: prompt,
    allowed: canAnswer ? ["clarify", "boundary", "pause", "move_on"] : ["boundary", "pause", "move_on"],
    // The real closing line, so the bridge does not thank them twice (style guard).
    nextQuestion: canAnswer ? `(after the candidate's questions) ${CLOSING_TEXT}` : `(now, answer nothing more) ${CLOSING_TEXT}`,
    used,
    budget: MAX_CANDIDATE_QUESTIONS,
    note: canAnswer
      ? "Answer process questions briefly and honestly, then ask if there is anything else."
      : "Close now with move_on. If they asked something, the bridge says in a few words that the hiring team can answer that (never leave a question unacknowledged).",
  });
  const decision = decisionOf(res);
  const meta = brainMeta(res, "Closing");
  if (decision === "boundary" || decision === "pause") return boundaryOrPause(c, decision, meta);
  if (decision === "clarify" && canAnswer) {
    // It spoke for the company (made-up facts, dropped and stopped), or nothing it wrote survived: the honest fixed answer.
    const madeUp = res?.dropped.some((d) => d.why === "speaks for the company") ?? false;
    if (madeUp || !c.reply.sentences.length) {
      c.reply.say(HIRING_TEAM_TEXT);
      meta.source = "fallback";
    }
    if (!c.reply.hasQuestion) c.reply.say(ANYTHING_ELSE_TEXT);
    return { kind: "clarification", questionId: CLOSING_QUESTION_ID, update: { followupsUsed: used + 1 }, meta, scoreAfter: false };
  }
  return endInterview(c, "closing", CLOSING_TEXT, meta.reason ?? "Closed the interview.", false, meta);
}

// ---------- Endings ----------

function endInterview(c: Ctx, decision: string, text: string, reason: string, score = false, meta: TurnMeta = {}): Outcome {
  c.reply.say(text);
  return {
    kind: "main",
    questionId: null,
    update: { status: "completed", finishedAt: c.now },
    meta: { ...meta, decision, reason, source: meta.source ?? "fixed" },
    scoreAfter: score && c.interview.stage === "core",
  };
}

function boundaryOrPause(c: Ctx, decision: "boundary" | "pause", meta: TurnMeta): Outcome {
  const at = c.now.toISOString();
  const scored = c.interview.stage === "core";
  if (decision === "pause") {
    c.reply.sentences.length = 0; // the fixed, kind line is what is said and stored
    c.state.notes.push({ at, questionId: c.question.id, kind: "comfort", note: "Signs of distress: stopped the interview kindly; the candidate may come back later." });
    c.reply.say(PAUSE_END_TEXT);
    return { kind: "main", questionId: null, update: { status: "abandoned", finishedAt: c.now }, meta: { ...meta, decision: "pause" }, scoreAfter: scored };
  }
  c.state.strikes += 1;
  c.state.notes.push({ at, questionId: c.question.id, kind: "boundary", note: `Hostile message (${c.state.strikes} of 2): set a calm boundary.` });
  if (c.state.strikes >= 2) {
    c.reply.say(BOUNDARY_END_TEXT);
    return { kind: "main", questionId: null, update: { status: "completed", finishedAt: c.now }, meta: { ...meta, decision: "boundary", reason: "Second hostile message: ended the session calmly." }, scoreAfter: scored };
  }
  if (!c.reply.sentences.length) c.reply.say(BOUNDARY_TEXT);
  if (!c.reply.hasQuestion) c.reply.say(currentPrompt(c.question, c.questionTurns));
  return { kind: "clarification", questionId: c.question.id, update: {}, meta: { ...meta, decision: "boundary" }, scoreAfter: false };
}

// ---------- Planning the core (after the intro) ----------

interface CorePlan {
  profile: CandidateProfile;
  questions: Question[];
  generated: Question[] | null;
  resumeClaims: ResumeClaimsData | null;
}

/** Plans being computed in this process (a second request awaits the first instead of planning twice). */
const inflightPlans = new Map<string, Promise<void>>();

/** Plan the core from the intro answers and store it while the interview is still in the intro. Never throws. */
async function planInBackground(deps: ServiceDeps, interviewId: string): Promise<void> {
  if (inflightPlans.has(interviewId)) return inflightPlans.get(interviewId);
  const run = (async () => {
    try {
      const interview = await deps.repo.getInterview(interviewId);
      if (!interview || interview.stage !== "intro" || interview.questionIds.length) return;
      const turns = (await deps.repo.listTurns(interviewId)).filter((t) => t.questionId === INTRO_QUESTION_ID);
      const plan = await planCore(deps, interview, turns);
      if (!plan.questions.length) return;
      await deps.repo.setPlan(interviewId, {
        candidateProfile: plan.profile,
        questionIds: plan.questions.map((q) => q.id),
        generatedQuestions: plan.generated,
        resumeClaims: plan.resumeClaims,
      });
    } catch (e) {
      logOf(deps)(`background plan failed: ${errName(e)}`);
    } finally {
      inflightPlans.delete(interviewId);
    }
  })();
  inflightPlans.set(interviewId, run);
  return run;
}

/** The plan stored in the background, else the one being computed here, else a fresh one. */
async function ensurePlan(deps: ServiceDeps, interview: InterviewRecord): Promise<CorePlan> {
  const pending = inflightPlans.get(interview.id);
  if (pending) await pending;
  const fresh = (await deps.repo.getInterview(interview.id)) ?? interview;
  if (fresh.questionIds.length) {
    const questions = fresh.questionIds.map((id) => resolveQuestion(fresh, id));
    return { profile: fresh.candidateProfile ?? { ...EMPTY_PROFILE }, questions, generated: fresh.generatedQuestions, resumeClaims: fresh.resumeClaims };
  }
  const turns = (await deps.repo.listTurns(interview.id)).filter((t) => t.questionId === INTRO_QUESTION_ID);
  return planCore(deps, fresh, turns);
}

/**
 * Hidden profile + tailored questions, then the 8-question mix. Never blocks the interview:
 * a failed profile becomes the empty profile, failed generation (after one retry) becomes bank questions.
 */
async function planCore(deps: ServiceDeps, interview: InterviewRecord, introTurns: TurnRecord[]): Promise<CorePlan> {
  const log = logOf(deps);
  const llm = tryLlm(deps);
  const track = trackOf(interview);
  const answers = introTurns.filter((t) => t.role === "candidate" && t.kind !== "clarification").map((t) => t.text);
  const claims = (interview.resumeClaims?.claims ?? []).map((c) => (c.project ? `${c.claim} (${c.project})` : c.claim));

  let profile: CandidateProfile = { ...EMPTY_PROFILE };
  if (llm && answers.some((a) => a.trim())) {
    try {
      profile = (await extractProfile({ llm: llm.client, model: llm.chatModel, track, level: interview.level, answers, resumeClaims: claims })).profile;
    } catch (e) {
      log(`profile failed: ${errName(e)}`);
    }
  }

  let generated: Question[] = [];
  for (let attempt = 0; llm && attempt < PLAN_TRIES && generated.length === 0; attempt++) {
    try {
      generated = (
        await planQuestions({
          llm: llm.client,
          model: llm.chatModel,
          track,
          level: interview.level,
          profile,
          resumeClaims: claims,
          count: GENERATED_CORE_QUESTIONS,
          interviewId: interview.id,
        })
      ).questions;
    } catch (e) {
      log(`question planning failed (try ${attempt + 1}): ${errName(e)}`);
    }
  }

  const bankCount = CORE_QUESTIONS - generated.length;
  let bank: Question[];
  let resumeClaims = interview.resumeClaims;
  if (track.id === "resume") {
    // Resume templates are all level "junior" in the bank and are filled from the claims.
    const all = interview.resumeClaims?.claims ?? [];
    const templates = all.length ? pickQuestions("resume", "junior", bankCount, interview.id) : [];
    const fills: ResumeClaimsData["fills"] = {};
    bank = templates.map((t, i) => {
      const c = all[i % all.length];
      fills[t.id] = { claim: c.claim, project: c.project ?? c.claim };
      return fillResumeTemplate(t, fills[t.id]);
    });
    resumeClaims = { claims: all, fills };
  } else {
    bank = pickBankQuestions(track.id, interview.level, Math.max(bankCount, BANK_CORE_QUESTIONS), interview.id, profile.stack).slice(0, bankCount);
  }

  return {
    profile,
    questions: interleave(bank, generated).slice(0, CORE_QUESTIONS),
    generated: generated.length ? generated : null,
    resumeClaims,
  };
}

// ---------- Memory notes ----------

/** Write the hidden memory note for a finished question. Never throws. */
async function writeNoteAndStore(deps: ServiceDeps, interviewId: string, question: Question, transcript: TranscriptTurn[]): Promise<void> {
  const llm = tryLlm(deps);
  if (!llm) return;
  try {
    const { note } = await writeMemoryNote({ llm: llm.client, model: llm.chatModel, question, transcript });
    if (note) await deps.repo.setMemoryNote(interviewId, question.id, note);
  } catch (e) {
    logOf(deps)(`memory note skipped: ${errName(e)}`);
  }
}

// ---------- Scoring ----------

/**
 * Score one finished question and store the report. Never throws.
 * On failure the report is stored as pending_retry (or failed after MAX_REPORT_ATTEMPTS).
 * Inputs are only the Question and the transcript ({ role, text, at }): integrity signals and the
 * brain's notes cannot reach it.
 */
export async function scoreAndStore(
  deps: ServiceDeps,
  interviewId: string,
  question: Question,
  transcript: TranscriptTurn[],
  priorAttempts: number,
  tries: number,
): Promise<ReportStatus> {
  const log = logOf(deps);
  const llm = tryLlm(deps);
  let attempts = priorAttempts;
  for (let i = 0; i < tries && llm; i++) {
    attempts += 1;
    try {
      const { report, usage } = await scoreQuestion({ llm: llm.client, model: llm.scoreModel, question, transcript });
      const percent = computeQuestionScore(question.id, question.rubric, report.criteria).percent;
      await deps.repo.upsertReport(
        {
          interviewId,
          questionId: question.id,
          status: "ok",
          report,
          overallPercent: percent,
          model: llm.scoreModel,
          promptVersion: report.promptVersion,
          promptHash: report.promptHash,
          promptTokens: usage.promptTokens,
          completionTokens: usage.completionTokens,
          attempts,
        },
        nowOf(deps),
      );
      return "ok";
    } catch (e) {
      log(`scoring attempt failed: ${errName(e)}`);
    }
  }
  if (!llm) attempts += 1;
  const status: ReportStatus = attempts >= MAX_REPORT_ATTEMPTS ? "failed" : "pending_retry";
  try {
    await deps.repo.upsertReport(
      {
        interviewId,
        questionId: question.id,
        status,
        report: null,
        overallPercent: null,
        model: llm?.scoreModel ?? null,
        promptVersion: SCORER_PROMPT.version,
        promptHash: SCORER_PROMPT.hash,
        promptTokens: 0,
        completionTokens: 0,
        attempts,
      },
      nowOf(deps),
    );
  } catch (e) {
    log(`could not store pending report: ${errName(e)}`);
  }
  return status;
}

/** Retry reports left pending by an earlier request. Called after the response is sent. Never throws. */
export async function retryPendingReports(deps: ServiceDeps, userId: string, limit = 1): Promise<void> {
  try {
    const pending = await deps.repo.listPendingReports(userId, limit);
    for (const p of pending) {
      const interview = await deps.repo.getInterview(p.interviewId);
      if (!interview || interview.userId !== userId) continue;
      const question = resolveQuestion(interview, p.questionId);
      const turns = (await deps.repo.listTurns(interview.id)).filter((t) => t.questionId === p.questionId);
      await scoreAndStore(deps, interview.id, question, scoringTranscript(question, turns), p.attempts, 1);
    }
  } catch (e) {
    logOf(deps)(`retry pending failed: ${errName(e)}`);
  }
}
