// Interview flow (server-side only). Storage and the LLM are injected so the whole state machine
// is unit-tested with an in-memory repo and a scripted LLM.
//
// Candidate-facing results are built only by `toCandidateTurn`, which parses through a strict schema:
// no scores, flags, rubric, key points, gap-check output or transcript history.
import { randomUUID } from "node:crypto";
import {
  SCORER_PROMPT,
  computeQuestionScore,
  extractResumeClaims,
  fillResumeTemplate,
  getQuestionById,
  getTrack,
  nextTurn,
  pickQuestions,
  planProbe,
  scoreQuestion,
  type LlmClient,
  type Question,
  type TranscriptTurn,
} from "@/ai-screening";
import { HttpError } from "@/server/http";
import {
  ABANDON_AFTER_MS,
  QUESTIONS_PER_INTERVIEW,
  classifyAnswer,
  closingMessage,
  followUpFallbackMessage,
  introMessage,
  momentMessage,
  nextQuestionMessage,
  reaskMessage,
  repeatMessage,
  wordCount,
  type AnswerClass,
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
  now?: () => Date;
  newId?: () => string;
  /** Logs short, content-free messages. Never receives candidate text. */
  log?: (message: string) => void;
}

/** A report is marked failed after this many scoring attempts. */
export const MAX_REPORT_ATTEMPTS = 5;
/** Scoring tries inside the answer request (each try already includes one JSON repair). */
export const SCORE_TRIES_IN_REQUEST = 2;
const MIN_RESUME_WORDS = 20;

const nowOf = (deps: ServiceDeps) => deps.now?.() ?? new Date();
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

// ---------- Questions and transcript ----------

/** The question for this interview, with resume templates filled from the stored claims. */
export function resolveQuestion(interview: Pick<InterviewRecord, "resumeClaims">, questionId: string): Question {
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

// ---------- Candidate view ----------

export function toCandidateTurn(interview: InterviewRecord, message: string, questionId: string | null): CandidateTurn {
  const total = Math.max(1, interview.questionIds.length);
  const done = questionId === null;
  const index = questionId === null ? total - 1 : interview.questionIds.indexOf(questionId);
  return CandidateTurnSchema.parse({
    interviewId: interview.id,
    status: done ? "completed" : interview.status,
    message,
    progress: { current: Math.min(Math.max(index + 1, 1), total), total },
    done,
  });
}

async function currentView(repo: InterviewRepo, interview: InterviewRecord): Promise<CandidateTurn> {
  const prompt = lastPromptTurn(await repo.listTurns(interview.id));
  if (!prompt) throw new Error("Interview has no interviewer turn");
  return toCandidateTurn(interview, prompt.text, prompt.questionId);
}

// ---------- Ownership ----------

/** Load an interview the user owns. Someone else's interview looks the same as a missing one. */
export async function loadOwned(repo: InterviewRepo, userId: string, interviewId: string): Promise<InterviewRecord> {
  const interview = await repo.getInterview(interviewId);
  if (!interview || interview.userId !== userId) throw new HttpError(404, "not_found", "Interview not found.");
  return interview;
}

async function getActiveInterview(deps: ServiceDeps, userId: string): Promise<InterviewRecord | null> {
  const active = await deps.repo.findActiveInterview(userId);
  if (!active) return null;
  const now = nowOf(deps);
  if (now.getTime() - active.lastActivityAt.getTime() > ABANDON_AFTER_MS) {
    await deps.repo.setStatus(active.id, ["in_progress", "paused"], "abandoned", now);
    return null;
  }
  return active;
}

// ---------- Start ----------

export async function startInterview(deps: ServiceDeps, userId: string, body: StartBody): Promise<CandidateTurn> {
  const { repo } = deps;
  const track = getTrack(body.trackId);
  if (!track || !track.enabled) throw new HttpError(422, "invalid_track", "That interview track is not available.");
  if (await getActiveInterview(deps, userId)) {
    throw new HttpError(409, "active_interview", "You already have an interview in progress.", "Continue it from the interview page.");
  }

  const id = deps.newId?.() ?? randomUUID();
  let questions: Question[];
  let resumeClaims: ResumeClaimsData | null = null;

  if (track.id === "resume") {
    const text = (body.resumeText ?? "").trim();
    if (wordCount(text) < MIN_RESUME_WORDS) {
      throw new HttpError(422, "resume_required", "Please paste your resume text to start this round.", "A few lines about your work is enough.");
    }
    const llm = tryLlm(deps);
    let claims: ResumeClaimsData["claims"] = [];
    try {
      if (!llm) throw new Error("llm unavailable");
      claims = (await extractResumeClaims({ llm: llm.client, model: llm.chatModel, resumeText: text })).claims;
    } catch (e) {
      logOf(deps)(`resume claims failed: ${errName(e)}`);
      throw new HttpError(503, "resume_unavailable", "We couldn't read your resume just now.", "Please try again in a moment.");
    }
    if (claims.length === 0) {
      throw new HttpError(422, "resume_no_claims", "We couldn't find specific work to ask about.", "Please add a little more detail about projects you worked on.");
    }
    // Resume templates are all level "junior" in the bank, whatever the candidate's level.
    const templates = pickQuestions("resume", "junior", QUESTIONS_PER_INTERVIEW, id);
    const fills: ResumeClaimsData["fills"] = {};
    questions = templates.map((t, i) => {
      const c = claims[i % claims.length];
      fills[t.id] = { claim: c.claim, project: c.project ?? c.claim };
      return fillResumeTemplate(t, fills[t.id]);
    });
    resumeClaims = { claims, fills };
  } else {
    questions = pickQuestions(track.id, body.level, QUESTIONS_PER_INTERVIEW, id);
  }
  if (questions.length === 0) throw new HttpError(422, "no_questions", "This track has no questions for that level yet.");

  const first = questions[0];
  const firstTurn: NewTurn = {
    interviewId: id,
    questionId: first.id,
    role: "interviewer",
    kind: "main",
    text: introMessage(questions.length, first.text),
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
        questionIds: questions.map((q) => q.id),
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
  return toCandidateTurn(interview, firstTurn.text, first.id);
}

// ---------- Current / pause / resume ----------

/** The user's in-progress or paused interview, at the same question, so a refresh resumes in place. */
export async function getCurrentInterview(deps: ServiceDeps, userId: string): Promise<CandidateCurrent> {
  const active = await getActiveInterview(deps, userId);
  return { interview: active ? await currentView(deps.repo, active) : null };
}

export async function pauseInterview(deps: ServiceDeps, userId: string, interviewId: string): Promise<CandidateTurn> {
  return changeStatus(deps, userId, interviewId, "in_progress", "paused");
}

export async function resumeInterview(deps: ServiceDeps, userId: string, interviewId: string): Promise<CandidateTurn> {
  return changeStatus(deps, userId, interviewId, "paused", "in_progress");
}

async function changeStatus(
  deps: ServiceDeps,
  userId: string,
  interviewId: string,
  from: "in_progress" | "paused",
  to: "in_progress" | "paused",
): Promise<CandidateTurn> {
  let interview = await loadOwned(deps.repo, userId, interviewId);
  if (interview.status === from) {
    interview = (await deps.repo.setStatus(interviewId, [from], to, nowOf(deps))) ?? (await loadOwned(deps.repo, userId, interviewId));
  }
  if (interview.status !== to) throw new HttpError(409, "not_active", "This interview is no longer active.");
  return currentView(deps.repo, interview);
}

// ---------- Answer ----------

type Step = { type: "clarification" | "reask" | "followup"; text: string } | { type: "close" };

export async function submitAnswer(
  deps: ServiceDeps,
  userId: string,
  interviewId: string,
  body: AnswerBody,
): Promise<CandidateTurn> {
  const { repo } = deps;
  const now = nowOf(deps);
  const interview = await loadOwned(repo, userId, interviewId);

  // Idempotency: a repeated key returns the same reply and never adds a turn.
  let candidateTurn = await repo.findTurnByKey(interviewId, body.idempotencyKey);
  if (candidateTurn) {
    const reply = await repo.findReply(candidateTurn.id);
    if (reply) return toCandidateTurn(interview, reply.text, reply.questionId);
  }

  if (interview.status === "paused") throw new HttpError(409, "interview_paused", "This interview is paused.", "Resume it to continue.");
  if (interview.status !== "in_progress") throw new HttpError(409, "interview_finished", "This interview has finished.");

  const questionId = interview.questionIds[interview.currentIndex];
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
    const inserted = await repo.insertCandidateTurn(
      {
        interviewId,
        questionId,
        role: "candidate",
        kind,
        text: body.text,
        idempotencyKey: body.idempotencyKey,
        replyToTurnId: null,
      },
      now,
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

  const step = await decideStep(deps, interview, question, questionTurns, classifyAnswer(candidateTurn.text));

  const base = { interviewId, role: "interviewer" as const, idempotencyKey: null, replyToTurnId: candidateTurn.id };
  let reply: NewTurn;
  let update: StateUpdate = {};
  if (step.type === "close") {
    const next = interview.currentIndex + 1;
    if (next < interview.questionIds.length) {
      const nextQuestion = resolveQuestion(interview, interview.questionIds[next]);
      reply = { ...base, questionId: nextQuestion.id, kind: "main", text: nextQuestionMessage(interview.currentIndex, nextQuestion.text) };
      update = { currentIndex: next, followupsUsed: 0 };
    } else {
      reply = { ...base, questionId: null, kind: "main", text: closingMessage(interview.currentIndex) };
      update = { status: "completed", finishedAt: now };
    }
  } else {
    reply = { ...base, questionId, kind: step.type, text: step.text };
    if (step.type === "followup") update = { followupsUsed: interview.followupsUsed + 1 };
  }

  const committed = await repo.commitReply({
    interviewId,
    expected: { status: interview.status, currentIndex: interview.currentIndex, followupsUsed: interview.followupsUsed },
    update,
    reply,
    now,
  });
  if (!committed) {
    const existing = await repo.findReply(candidateTurn.id);
    if (existing) return toCandidateTurn((await repo.getInterview(interviewId)) ?? interview, existing.text, existing.questionId);
    throw new HttpError(409, "conflict", "The interview moved on.", "Reload the page to see the current question.");
  }

  // The question is finished: score it now. Never throws; a failure leaves a pending_retry report.
  if (step.type === "close") {
    await scoreAndStore(deps, interviewId, question, scoringTranscript(question, questionTurns), 0, SCORE_TRIES_IN_REQUEST);
  }
  return toCandidateTurn(committed.interview, committed.reply.text, committed.reply.questionId);
}

async function decideStep(
  deps: ServiceDeps,
  interview: InterviewRecord,
  question: Question,
  questionTurns: TurnRecord[],
  cls: AnswerClass,
): Promise<Step> {
  const prompt = currentPrompt(question, questionTurns);
  if (cls === "repeat") return { type: "clarification", text: repeatMessage(prompt) };
  if (cls === "moment") return { type: "clarification", text: momentMessage(prompt) };

  const reaskUsed = questionTurns.some((t) => t.role === "interviewer" && t.kind === "reask");
  if (cls === "short") return reaskUsed ? { type: "close" } : { type: "reask", text: reaskMessage(prompt) };

  if (interview.followupsUsed >= question.maxFollowUps) return { type: "close" };

  const unused = question.followUps.slice(interview.followupsUsed);
  const fallback = (): Step => (unused.length ? { type: "followup", text: followUpFallbackMessage(unused[0]) } : { type: "close" });

  const llm = tryLlm(deps);
  if (!llm) return fallback();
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
    return fallback();
  }
  if (probe.plan.complete) return { type: "close" };

  try {
    const turn = await nextTurn({
      llm: llm.client,
      model: llm.chatModel,
      track: getTrack(interview.trackId) ?? { id: interview.trackId, title: interview.trackId, description: "", enabled: true },
      level: interview.level,
      question,
      transcript,
      probe: probe.plan,
      followUpSuggestions: unused,
      followUpsUsed: interview.followupsUsed,
    });
    return turn.action === "follow_up" ? { type: "followup", text: turn.message } : { type: "close" };
  } catch (e) {
    logOf(deps)(`interviewer fell back: ${errName(e)}`);
    return fallback();
  }
}

// ---------- Scoring ----------

/**
 * Score one finished question and store the report. Never throws.
 * On failure the report is stored as pending_retry (or failed after MAX_REPORT_ATTEMPTS).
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
