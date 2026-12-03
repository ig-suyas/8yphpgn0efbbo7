// Interview flow (server-side only). Storage, the LLM and the clock are injected so the whole state
// machine is unit-tested with an in-memory repo, a scripted LLM and a fake clock.
//
// Stages: intro (not scored: stack and recent work, at most one follow-up) -> hidden extractProfile +
// planQuestions -> core (8 scored questions, bank and tailored interleaved) -> closing.
// The interview is continuous: a refresh resumes the same question; idle beyond the limit ends it.
//
// Candidate-facing results are built only by `toCandidateTurn` / `endedTurn`, which parse through a
// strict schema: no scores, flags, rubric, key points, gap-check output, integrity signals or history.
//
// LLM budget per candidate turn on the normal path: at most 3 calls.
//   intro end:      extractProfile + planQuestions (+1 retry only if it fails)
//   core follow-up: gap check + interviewer
//   core close:     gap check + scorer + memory note (scorer and note run in parallel)
import { randomUUID } from "node:crypto";
import {
  EMPTY_PROFILE,
  SCORER_PROMPT,
  computeQuestionScore,
  extractProfile,
  extractResumeClaims,
  fillResumeTemplate,
  getQuestionById,
  getTrack,
  isGeneratedQuestionId,
  nextTurn,
  pickQuestions,
  planProbe,
  planQuestions,
  scoreQuestion,
  writeMemoryNote,
  type CandidateProfile,
  type LlmClient,
  type Question,
  type TranscriptTurn,
} from "@/ai-screening";
import { deriveIntegrity, type InputMode, type RawSignals } from "@/lib/integrity";
import { HttpError } from "@/server/http";
import {
  BANK_CORE_QUESTIONS,
  CORE_QUESTIONS,
  DEFAULT_TIMING,
  ENDED_TEXT,
  GENERATED_CORE_QUESTIONS,
  INTRO_FOLLOWUP_TEXT,
  INTRO_QUESTION_ID,
  INTRO_TEXT,
  VAGUE_INTRO_WORDS,
  classifyAnswer,
  clarifyFallbackMessage,
  closingMessage,
  coreStartMessage,
  followUpFallbackMessage,
  interleave,
  isIdle,
  momentMessage,
  nextQuestionMessage,
  pacing,
  pickBankQuestions,
  reaskMessage,
  repeatMessage,
  wordCount,
  wrapUpMessage,
  type AnswerClass,
  type Pacing,
  type Timing,
} from "./flow";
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
}

export interface ServiceDeps {
  repo: InterviewRepo;
  /** Lazy so a missing LLM config never blocks saving an answer. */
  llm: () => LlmDeps;
  /** Injected clock (tests). */
  now?: () => Date;
  newId?: () => string;
  /** Logs short, content-free messages. Never receives candidate text. */
  log?: (message: string) => void;
  /** Pacing and idle limits; defaults to DEFAULT_TIMING. */
  timing?: Partial<Timing>;
}

/** A report is marked failed after this many scoring attempts. */
export const MAX_REPORT_ATTEMPTS = 5;
/** Scoring tries inside the answer request (each try already includes one JSON repair). */
export const SCORE_TRIES_IN_REQUEST = 2;
/** planQuestions tries before falling back to bank questions (first try + one retry). */
export const PLAN_TRIES = 2;
const MIN_RESUME_WORDS = 20;

const nowOf = (deps: ServiceDeps) => deps.now?.() ?? new Date();
const timingOf = (deps: ServiceDeps): Timing => ({ ...DEFAULT_TIMING, ...deps.timing });
const logOf = (deps: ServiceDeps) => deps.log ?? ((m: string) => console.warn(`[interview] ${m}`));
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

/** The question for this interview: intro, a tailored question, or a bank question (resume templates filled). */
export function resolveQuestion(
  interview: Pick<InterviewRecord, "resumeClaims" | "generatedQuestions" | "trackId" | "level">,
  questionId: string,
): Question {
  if (questionId === INTRO_QUESTION_ID) return introQuestion(interview);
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

/** Turns of one question for the gap check and scorer: no clarification exchanges, plain question text. */
export function scoringTranscript(question: Question, questionTurns: TurnRecord[]): TranscriptTurn[] {
  return questionTurns
    .filter((t) => t.kind !== "clarification")
    .map((t) => ({
      role: t.role,
      text: t.role === "interviewer" && t.kind === "main" ? question.text : t.text,
      at: t.createdAt.toISOString(),
    }));
}

/** The question or follow-up the candidate is currently answering (ignores clarifications and re-asks). */
function currentPrompt(question: Question, questionTurns: TurnRecord[]): string {
  for (let i = questionTurns.length - 1; i >= 0; i--) {
    const t = questionTurns[i];
    if (t.role !== "interviewer") continue;
    if (t.kind === "main") return question.text;
    if (t.kind === "followup") return t.text;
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

const currentQuestionId = (i: InterviewRecord) => (i.stage === "intro" ? INTRO_QUESTION_ID : i.questionIds[i.currentIndex]);

/** Memory notes of the finished questions, in asking order. */
function earlierNotes(interview: InterviewRecord): string[] {
  return interview.questionIds
    .slice(0, interview.currentIndex)
    .map((id) => interview.memoryNotes[id])
    .filter((n): n is string => typeof n === "string" && n.length > 0);
}

// ---------- Candidate view ----------

function progressOf(interview: InterviewRecord, questionId: string | null) {
  const total = Math.max(1, interview.questionIds.length || CORE_QUESTIONS);
  if (questionId === null) return { current: total, total };
  if (questionId === INTRO_QUESTION_ID) return { current: 0, total };
  const index = interview.questionIds.indexOf(questionId);
  return { current: Math.min(Math.max(index + 1, 1), total), total };
}

export function toCandidateTurn(interview: InterviewRecord, message: string, questionId: string | null): CandidateTurn {
  const done = questionId === null;
  return CandidateTurnSchema.parse({
    interviewId: interview.id,
    status: done ? "completed" : interview.status,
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
 * Also the keep-alive: the interview page calls it while the candidate is typing.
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

// ---------- Answer ----------

type Step =
  | { type: "clarification" | "reask" | "followup"; text: string }
  | { type: "close"; reason: "done" | "soft_cap" | "hard_stop" };

export interface SubmitOptions {
  /** Which route received the answer (server-decided, never from the client). Default "text". */
  inputMode?: InputMode;
}

/** The raw signals to store: the client's, with the server-decided input mode. */
function storedSignals(signals: RawSignals | undefined, inputMode: InputMode, serverAnswerMs: number | null): RawSignals | null {
  if (signals) return { ...signals, inputMode };
  if (inputMode === "text") return null;
  // A voice answer without client data still records that it was spoken (admin transcript label).
  return { answerMs: serverAnswerMs ?? 0, focusLostCount: 0, focusLostMs: 0, focusEvents: [], pasteCount: 0, pastedChars: 0, typedChars: 0, inputMode };
}

/**
 * Save an answer and produce the interviewer's reply. Text answers (POST .../answer) and voice answers
 * (POST .../answer-audio, after speech-to-text) share this exact pipeline: save, gap check,
 * interviewer, scoring, idempotency and retry.
 */
export async function submitAnswer(
  deps: ServiceDeps,
  userId: string,
  interviewId: string,
  body: AnswerBody,
  options: SubmitOptions = {},
): Promise<CandidateTurn> {
  const inputMode: InputMode = options.inputMode ?? "text";
  const { repo } = deps;
  const now = nowOf(deps);
  let interview = await loadOwned(repo, userId, interviewId);

  // Idempotency: a repeated key returns the same reply and never adds a turn.
  let candidateTurn = await repo.findTurnByKey(interviewId, body.idempotencyKey);
  if (candidateTurn) {
    const reply = await repo.findReply(candidateTurn.id);
    if (reply) return toCandidateTurn(interview, reply.text, reply.questionId);
  }

  interview = await applyIdleRule(deps, interview);
  if (interview.status === "abandoned") throw endedError();
  if (interview.status !== "in_progress") throw new HttpError(409, "interview_finished", "This interview has finished.");

  const questionId = currentQuestionId(interview);
  const question = resolveQuestion(interview, questionId);
  const questionTurns = (await repo.listTurns(interviewId)).filter((t) => t.questionId === questionId);

  if (candidateTurn) {
    // Retry of a saved answer whose reply was never written (e.g. the server failed mid-way).
    if (candidateTurn.questionId !== questionId) {
      throw new HttpError(409, "stale_answer", "This answer was already handled.", "Reload the page to see the current question.");
    }
  } else {
    // Save the answer first, so it is never lost even if everything after this fails.
    const cls = classifyAnswer(body.text);
    const answering = lastPromptTurn(questionTurns);
    const kind: TurnKind = cls === "repeat" || cls === "moment" ? "clarification" : (answering?.kind ?? "main");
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
      if (reply) return toCandidateTurn(interview, reply.text, reply.questionId);
      throw new HttpError(409, "answer_in_progress", "Your answer is still being processed.", "Please try again in a moment.");
    }
    candidateTurn = inserted;
    questionTurns.push(inserted);
  }

  const cls = classifyAnswer(candidateTurn.text);
  const questionStart = questionTurns.find((t) => t.role === "interviewer")?.createdAt ?? interview.startedAt;
  const pace = pacing(now, interview.startedAt, questionStart, timingOf(deps));
  const base = { interviewId, role: "interviewer" as const, idempotencyKey: null, replyToTurnId: candidateTurn.id };

  let reply: NewTurn;
  let update: StateUpdate = {};
  let scoreAfter = false;

  if (interview.stage === "intro") {
    const step = decideIntroStep(interview, question, questionTurns, cls, pace);
    if (step.type !== "close") {
      reply = { ...base, questionId, kind: step.type, text: step.text };
      if (step.type === "followup") update = { followupsUsed: interview.followupsUsed + 1 };
    } else if (step.reason === "hard_stop") {
      reply = { ...base, questionId: null, kind: "main", text: closingMessage(0) };
      update = { status: "completed", finishedAt: now };
    } else {
      const plan = await planCore(deps, interview, questionTurns);
      if (plan.questions.length === 0) {
        reply = { ...base, questionId: null, kind: "main", text: closingMessage(0) };
        update = { status: "completed", finishedAt: now, candidateProfile: plan.profile };
      } else {
        const first = plan.questions[0];
        reply = { ...base, questionId: first.id, kind: "main", text: coreStartMessage(first.text) };
        update = {
          stage: "core",
          questionIds: plan.questions.map((q) => q.id),
          currentIndex: 0,
          followupsUsed: 0,
          candidateProfile: plan.profile,
          generatedQuestions: plan.generated,
          resumeClaims: plan.resumeClaims,
        };
      }
    }
  } else {
    const step = await decideCoreStep(deps, interview, question, questionTurns, cls, pace);
    if (step.type === "close") {
      scoreAfter = true;
      const next = interview.currentIndex + 1;
      const endNow = step.reason === "hard_stop" || pace.wrapUp || next >= interview.questionIds.length;
      if (endNow) {
        reply = { ...base, questionId: null, kind: "main", text: closingMessage(interview.currentIndex) };
        update = { status: "completed", finishedAt: now };
      } else {
        const nextQuestion = resolveQuestion(interview, interview.questionIds[next]);
        const text =
          step.reason === "soft_cap" ? wrapUpMessage(nextQuestion.text) : nextQuestionMessage(interview.currentIndex, nextQuestion.text);
        reply = { ...base, questionId: nextQuestion.id, kind: "main", text };
        update = { currentIndex: next, followupsUsed: 0 };
      }
    } else {
      reply = { ...base, questionId, kind: step.type, text: step.text };
      if (step.type === "followup") update = { followupsUsed: interview.followupsUsed + 1 };
    }
  }

  const committed = await repo.commitReply({
    interviewId,
    expected: { status: interview.status, stage: interview.stage, currentIndex: interview.currentIndex, followupsUsed: interview.followupsUsed },
    update,
    reply,
    now,
  });
  if (!committed) {
    const existing = await repo.findReply(candidateTurn.id);
    if (existing) return toCandidateTurn((await repo.getInterview(interviewId)) ?? interview, existing.text, existing.questionId);
    throw new HttpError(409, "conflict", "The interview moved on.", "Reload the page to see the current question.");
  }

  // The core question is finished: score it and write its memory note, in parallel. Neither throws;
  // a scoring failure leaves a pending_retry report, a note failure just skips the note.
  if (scoreAfter) {
    const transcript = scoringTranscript(question, questionTurns);
    await Promise.all([
      scoreAndStore(deps, interviewId, question, transcript, 0, SCORE_TRIES_IN_REQUEST),
      writeNoteAndStore(deps, interviewId, question, transcript),
    ]);
  }
  return toCandidateTurn(committed.interview, committed.reply.text, committed.reply.questionId);
}

/** Intro: fixed messages only (no LLM). At most one follow-up when the answer is vague. */
function decideIntroStep(interview: InterviewRecord, question: Question, questionTurns: TurnRecord[], cls: AnswerClass, pace: Pacing): Step {
  if (pace.hardStop) return { type: "close", reason: "hard_stop" };
  const prompt = currentPrompt(question, questionTurns);
  if (cls === "repeat") return { type: "clarification", text: repeatMessage(prompt) };
  if (cls === "moment") return { type: "clarification", text: momentMessage(prompt) };
  const words = questionTurns
    .filter((t) => t.role === "candidate" && t.kind !== "clarification")
    .reduce((n, t) => n + wordCount(t.text), 0);
  if (!pace.softCap && interview.followupsUsed < question.maxFollowUps && words < VAGUE_INTRO_WORDS) {
    return { type: "followup", text: INTRO_FOLLOWUP_TEXT };
  }
  return { type: "close", reason: "done" };
}

async function decideCoreStep(
  deps: ServiceDeps,
  interview: InterviewRecord,
  question: Question,
  questionTurns: TurnRecord[],
  cls: AnswerClass,
  pace: Pacing,
): Promise<Step> {
  // At the hard stop, any reply from the candidate closes the interview.
  if (pace.hardStop) return { type: "close", reason: "hard_stop" };

  const prompt = currentPrompt(question, questionTurns);
  if (cls === "repeat") return { type: "clarification", text: repeatMessage(prompt) };
  if (cls === "moment") return { type: "clarification", text: momentMessage(prompt) };

  // Past the soft cap: wrap up politely after this answer and move on.
  if (pace.softCap) return { type: "close", reason: "soft_cap" };

  const reaskUsed = questionTurns.some((t) => t.role === "interviewer" && t.kind === "reask");
  if (cls === "short") return reaskUsed ? { type: "close", reason: "done" } : { type: "reask", text: reaskMessage(prompt) };

  if (interview.followupsUsed >= question.maxFollowUps) return { type: "close", reason: "done" };

  const unused = question.followUps.slice(interview.followupsUsed);
  const bankFollowUp = (): Step =>
    unused.length ? { type: "followup", text: followUpFallbackMessage(unused[0]) } : { type: "close", reason: "done" };

  const llm = tryLlm(deps);
  if (!llm) return bankFollowUp();
  const transcript = scoringTranscript(question, questionTurns);

  const probe = await planProbe({
    llm: llm.client,
    model: llm.chatModel,
    question,
    transcriptForThisQuestion: transcript,
    followUpsUsed: interview.followupsUsed,
  });
  if (!probe.ok) {
    logOf(deps)(`gap check fell back: ${probe.reason}`);
    return bankFollowUp();
  }
  const plan = probe.plan;
  if (plan.intent === "dont_know" && reaskUsed) return { type: "close", reason: "done" };
  if (plan.intent === "answer" && plan.complete) return { type: "close", reason: "done" };

  const fallback = (): Step =>
    plan.intent === "question"
      ? { type: "clarification", text: clarifyFallbackMessage(prompt) }
      : plan.intent === "dont_know"
        ? { type: "reask", text: reaskMessage(prompt) }
        : bankFollowUp();

  try {
    const turn = await nextTurn({
      llm: llm.client,
      model: llm.chatModel,
      track: trackOf(interview),
      level: interview.level,
      question,
      transcript,
      probe: plan,
      followUpSuggestions: unused,
      followUpsUsed: interview.followupsUsed,
      profile: interview.candidateProfile,
      memoryNotes: earlierNotes(interview),
    });
    if (turn.action === "clarify") return { type: "clarification", text: turn.message };
    if (turn.action === "follow_up") return { type: plan.intent === "dont_know" ? "reask" : "followup", text: turn.message };
    return { type: "close", reason: "done" };
  } catch (e) {
    logOf(deps)(`interviewer fell back: ${errName(e)}`);
    return fallback();
  }
}

// ---------- Planning the core (after the intro) ----------

interface CorePlan {
  profile: CandidateProfile;
  questions: Question[];
  generated: Question[] | null;
  resumeClaims: ResumeClaimsData | null;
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
 * Inputs are only the Question and the transcript ({ role, text, at }): integrity signals cannot reach it.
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
