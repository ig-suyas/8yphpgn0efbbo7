// View models for the admin dashboard. Plain, serializable data: built on the server, rendered by the
// presentational components in src/components/admin, and by the dev preview with fixture data.
// ADMIN-ONLY. Never import these into candidate-facing code.

export type RangeKey = "7d" | "30d" | "all";
export type InterviewStatusKey = "in_progress" | "completed" | "abandoned";
export type LevelKey = "intern" | "junior" | "mid" | "senior";
export type SortKey = "started" | "activity" | "name";
export type SortDir = "asc" | "desc";
export type QuestionSource = "bank" | "tailored" | "resume";
export type ReportState = "ok" | "pending_retry" | "failed" | "not_scored";

export interface FunnelCounts {
  visitors: number;
  signedIn: number;
  started: number;
  completed: number;
  abandoned: number;
  inProgress: number;
}

export interface FunnelStep {
  key: "visitors" | "signedIn" | "started" | "completed";
  label: string;
  count: number;
  /** Percent of the previous step (null for the first step or when the previous step is 0). */
  conversion: number | null;
}

export interface TrendPoint {
  /** YYYY-MM-DD (UTC). */
  date: string;
  visitors: number;
  started: number;
  completed: number;
}

/** Where an unfinished interview stopped. */
export interface ProgressInfo {
  stage: "intro" | "core" | "done";
  /** 1-based question number being answered when it stopped (core stage only). */
  current: number | null;
  total: number;
  round: QuestionSource | null;
  /** Questions not yet finished. */
  left: number;
  /** Short human text, e.g. "Stopped at question 3 of 8, tailored round, 6 left". */
  text: string;
}

export interface InterviewSummary {
  id: string;
  name: string;
  email: string;
  isDemo: boolean;
  trackId: string;
  trackTitle: string;
  level: LevelKey;
  status: InterviewStatusKey;
  startedAt: string;
  lastActivityAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  progress: ProgressInfo;
  overallPercent: number | null;
  integrityCount: number;
  flagCount: number;
  pendingScores: number;
}

export interface OverviewData {
  range: RangeKey;
  includeSample: boolean;
  /** True when sample rows exist in the database (the note and toggle are shown). */
  hasSample: boolean;
  funnel: FunnelCounts;
  steps: FunnelStep[];
  trend: TrendPoint[];
  recent: InterviewSummary[];
  /** ISO time the data was read. */
  asOf: string;
}

export interface ListQuery {
  q: string;
  status: InterviewStatusKey | null;
  track: string | null;
  level: LevelKey | null;
  sort: SortKey;
  dir: SortDir;
  page: number;
  pageSize: number;
  includeSample: boolean;
}

export interface CandidateListData {
  rows: InterviewSummary[];
  total: number;
  query: ListQuery;
  pageCount: number;
  tracks: { id: string; title: string }[];
  hasSample: boolean;
}

export interface CriterionDetail {
  criterion: string;
  description: string;
  weight: number;
  /** The scorer's score; never changed by an override. Null when the scorer gave none. */
  originalScore: number | null;
  /** Score in effect (latest override, else original). */
  score: number | null;
  rationale: string;
  evidence: string[];
  override: OverrideItem | null;
}

export interface QuestionDetail {
  id: string;
  number: number;
  source: QuestionSource;
  text: string;
  reportState: ReportState;
  attempts: number;
  criteria: CriterionDetail[];
  /** Question percent from the scorer alone, and with overrides. */
  originalPercent: number | null;
  percent: number | null;
  strengths: string[];
  gaps: string[];
  model: string | null;
  promptVersion: string | null;
  promptHash: string | null;
}

export interface OverrideItem {
  id: string;
  questionId: string;
  questionNumber: number | null;
  criterion: string;
  originalScore: number;
  newScore: number;
  reason: string;
  by: string;
  at: string;
}

export type TurnLabel = "intro" | "question" | "follow-up" | "clarification" | "re-ask" | "closing";

export interface TranscriptItem {
  id: string;
  role: "interviewer" | "candidate";
  label: TurnLabel;
  questionId: string | null;
  questionNumber: number | null;
  text: string;
  at: string;
  /** Candidate turns: time since the prompt they answer, server-measured. */
  answerMs: number | null;
  /** Evidence quotes to highlight inside this turn (candidate turns only). */
  highlights: string[];
  /** Present only on spoken answers: the text is a machine transcript (phase 8). */
  inputMode?: "voice";
  /** Interviewer turns: why this was asked (phase 8b). */
  why?: TurnWhy;
  /** Interviewer turns: how long the candidate waited for it (phase 8b). */
  latency?: TurnLatency;
}

/** Why the interviewer said this. Admin-only. */
export interface TurnWhy {
  /** A brain decision (probe_gap, move_on, ...) or a fixed move (intro, closing, ...). */
  decision: string;
  reason: string | null;
  /** How the brain read the answer before it (strong, partial, ...). */
  quality: string | null;
  /** brain = the model wrote it, fixed = fixed text, fallback = the model was unusable. */
  source: "brain" | "fixed" | "fallback" | null;
}

/** Latency of one interviewer reply, in ms. Client values are reported by the candidate's browser. */
export interface TurnLatency {
  /** Server: answer received -> first sentence ready to speak. */
  firstSentenceMs: number | null;
  /** Client: silence waited before deciding the candidate had finished. */
  endDetectMs: number | null;
  /** Client: real end of speech -> first sound of the reply. */
  endToReplyStartMs: number | null;
  /** Client: real end of speech -> reply finished playing. */
  endToReplyEndMs: number | null;
  /** Sentences that needed a retry or the fallback line. */
  fallbacks: number;
}

/** The interviewer's own advisory notes (comfort, adaptation, skips, boundaries). Never change scores. */
export interface ConversationNotes {
  /** Follow-up difficulty at the end, -2 (eased) .. 2 (raised). */
  difficulty: number;
  notes: { kind: string; questionNumber: number | null; note: string; at: string }[];
  /** Replies with timing data, and their p50/p90 (ms). */
  latency: {
    replies: number;
    firstSentenceP50: number | null;
    firstSentenceP90: number | null;
    endToReplyStartP50: number | null;
    endToReplyStartP90: number | null;
  } | null;
}

export interface IntegrityItem {
  turnId: string;
  questionNumber: number | null;
  type: "focus_lost" | "paste" | "instant_long_answer" | "long_gap";
  severity: "low" | "medium" | "high";
  description: string;
  at: string;
  counts: { focusLost: number; pastes: number; pastedChars: number } | null;
}

export interface FlagItem {
  questionId: string;
  questionNumber: number;
  type: "off_topic" | "possible_external_assist" | "injection_attempt" | "other";
  evidence: string;
  note: string;
}

export interface CandidateDetail {
  id: string;
  /** For the whole-candidate export and delete. */
  userId: string;
  name: string;
  email: string;
  isDemo: boolean;
  consentAt: string | null;
  trackId: string;
  trackTitle: string;
  level: LevelKey;
  status: InterviewStatusKey;
  startedAt: string;
  finishedAt: string | null;
  lastActivityAt: string;
  durationMs: number | null;
  progress: ProgressInfo;
  models: string[];
  prompts: { version: string; hash: string }[];
  overall: { original: number | null; current: number | null; counted: number };
  questions: QuestionDetail[];
  transcript: TranscriptItem[];
  flags: FlagItem[];
  integrity: IntegrityItem[];
  overrides: OverrideItem[];
  profile: { stack: string[]; yearsExperience: number | null; projects: string[]; summary: string } | null;
  resumeClaims: { claim: string; project: string | null }[];
  memoryNotes: { questionId: string; questionNumber: number | null; note: string }[];
  conversation: ConversationNotes;
}
