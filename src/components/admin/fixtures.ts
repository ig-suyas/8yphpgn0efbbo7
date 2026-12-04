// Fixture data for the dev-only admin preview (/dev/admin-preview). Invented people, example.test emails.
import { buildFunnelSteps, progressInfo } from "@/lib/admin/format";
import type {
  CandidateDetail,
  CandidateListData,
  FunnelCounts,
  InterviewStatusKey,
  InterviewSummary,
  LevelKey,
  ListQuery,
  OverviewData,
  QuestionSource,
  TrendPoint,
} from "@/lib/admin/types";

export const FIXTURE_NOW = "2026-12-03T15:00:00.000Z";
const NOW_MS = Date.parse(FIXTURE_NOW);
const MIN = 60_000;
const DAY = 86_400_000;

export const FIXTURE_ADMIN = { name: "Rowan Achterberg", email: "rowan@example.test", image: null };

const TRACKS = [
  { id: "frontend", title: "Front-end Engineer" },
  { id: "backend", title: "Back-end Engineer" },
  { id: "fullstack", title: "Full-stack Engineer" },
  { id: "behavioral", title: "Behavioral Round" },
  { id: "resume", title: "Resume-specific Round (templates)" },
  { id: "devops", title: "DevOps / Cloud (suggested extra)" },
];

type Seed = [name: string, track: number, level: LevelKey, status: InterviewStatusKey, startedAgoMin: number, durMin: number, idx: number, round: QuestionSource | null, score: number | null, signals: number, flags: number, demo: boolean];

const SEEDS: Seed[] = [
  ["Ines Halvorsen", 0, "mid", "completed", 95, 38, 8, null, 74.2, 1, 0, true],
  ["Tomasz Ebbeling", 1, "senior", "in_progress", 12, 11, 2, "tailored", 68, 0, 0, true],
  ["Aiyana Okafor-Lind", 2, "junior", "completed", 60 * 5, 41, 8, null, 61.6, 3, 1, true],
  ["Pell Marchetti", 3, "intern", "abandoned", 60 * 26, 14, 2, "tailored", 48.8, 2, 0, true],
  ["Saoirse Vantongeren", 5, "mid", "completed", 60 * 30, 36, 8, null, 82.5, 0, 0, true],
  ["Kenji Albrecht-Moss", 0, "junior", "abandoned", 60 * 49, 6, 0, null, null, 0, 0, true],
  ["Mireille Oduya", 4, "junior", "completed", 60 * 75, 33, 6, null, 57.1, 4, 2, true],
  ["Dov Ranasinghe", 1, "mid", "completed", 60 * 99, 44, 8, null, 66.9, 1, 0, true],
  ["Lucía Brennagh", 2, "senior", "abandoned", 60 * 140, 22, 5, "bank", 59.4, 0, 1, true],
  ["Oskar Thandeka", 3, "junior", "completed", 60 * 190, 31, 8, null, 77.8, 0, 0, true],
  ["Hollis Varga-Ito", 5, "intern", "completed", 60 * 260, 39, 8, null, 53.3, 2, 0, true],
  ["Wren Castellano", 0, "senior", "completed", 60 * 400, 42, 8, null, 88.4, 0, 0, true],
];

function slug(name: string) {
  return name.toLowerCase().replace(/[^a-z]+/g, ".").replace(/^\.|\.$/g, "");
}

export const FIXTURE_ROWS: InterviewSummary[] = SEEDS.map(([name, t, level, status, ago, dur, idx, round, score, signals, flags, demo], k) => {
  const started = NOW_MS - ago * MIN;
  const last = started + dur * MIN;
  return {
    id: `3f6c0000-0000-4000-8000-${String(k + 1).padStart(12, "0")}`,
    name,
    email: `${slug(name)}@example.test`,
    isDemo: demo,
    trackId: TRACKS[t].id,
    trackTitle: TRACKS[t].title,
    level,
    status,
    startedAt: new Date(started).toISOString(),
    lastActivityAt: new Date(last).toISOString(),
    finishedAt: status === "in_progress" ? null : new Date(last + (status === "abandoned" ? 15 * MIN : 0)).toISOString(),
    durationMs: dur * MIN,
    progress: progressInfo({ status, stage: idx === 0 && status !== "completed" ? "intro" : "core", currentIndex: idx, total: 8, round }),
    overallPercent: score,
    integrityCount: signals,
    flagCount: flags,
    pendingScores: k === 6 ? 1 : 0,
  };
});

const COUNTS: FunnelCounts = { visitors: 184, signedIn: 57, started: 12, completed: 8, abandoned: 3, inProgress: 1 };

function trend(days: number): TrendPoint[] {
  return Array.from({ length: days }, (_, i) => {
    const d = new Date(NOW_MS - (days - 1 - i) * DAY);
    const wave = Math.round(4 + 3 * Math.sin(i / 2.3) + (i % 7 === 2 ? 4 : 0));
    return {
      date: d.toISOString().slice(0, 10),
      visitors: wave + 2,
      started: i % 3 === 0 ? 1 : i % 5 === 0 ? 2 : 0,
      completed: i % 4 === 0 ? 1 : 0,
    };
  });
}

export function fixtureOverview(empty = false): OverviewData {
  const funnel = empty ? { visitors: 0, signedIn: 0, started: 0, completed: 0, abandoned: 0, inProgress: 0 } : COUNTS;
  return {
    range: "30d",
    includeSample: true,
    hasSample: !empty,
    funnel,
    steps: buildFunnelSteps(funnel),
    trend: empty ? trend(30).map((p) => ({ ...p, visitors: 0, started: 0, completed: 0 })) : trend(30),
    recent: empty ? [] : FIXTURE_ROWS.slice(0, 6),
    asOf: FIXTURE_NOW,
  };
}

export function fixtureList(query: ListQuery): CandidateListData {
  const q = query.q.toLowerCase();
  const rows = FIXTURE_ROWS.filter(
    (r) =>
      (!q || r.name.toLowerCase().includes(q) || r.email.includes(q)) &&
      (!query.status || r.status === query.status) &&
      (!query.track || r.trackId === query.track) &&
      (!query.level || r.level === query.level) &&
      (query.includeSample || !r.isDemo),
  );
  const pageCount = Math.max(1, Math.ceil(rows.length / query.pageSize));
  const page = Math.min(query.page, pageCount);
  return {
    rows: rows.slice((page - 1) * query.pageSize, page * query.pageSize),
    total: rows.length,
    query: { ...query, page },
    pageCount,
    tracks: TRACKS,
    hasSample: true,
  };
}

const at = (minAfterStart: number, sec = 0) => new Date(NOW_MS - 95 * MIN + minAfterStart * MIN + sec * 1000).toISOString();

export function fixtureDetail(): CandidateDetail {
  const r = FIXTURE_ROWS[2];
  return {
    id: r.id,
    userId: "3f6c0000-0000-4000-9000-000000000001",
    name: r.name,
    email: r.email,
    isDemo: true,
    consentAt: at(-1),
    trackId: r.trackId,
    trackTitle: r.trackTitle,
    level: r.level,
    status: "completed",
    startedAt: at(0),
    finishedAt: at(41),
    lastActivityAt: at(41),
    durationMs: 41 * MIN,
    progress: progressInfo({ status: "completed", stage: "core", currentIndex: 8, total: 8, round: null }),
    models: ["openai/gpt-oss-120b"],
    prompts: [{ version: "scorer-v1", hash: "9f2c4e71ab03d5e8c6f1a2b49d7e0c35" }],
    overall: { original: 58.9, current: 61.6, counted: 3 },
    questions: [
      {
        id: "fs-junior-002",
        number: 1,
        source: "bank",
        text: "A form on your site sometimes saves twice when people double-click Submit. How would you find out why and stop it happening?",
        reportState: "ok",
        attempts: 1,
        criteria: [
          {
            criterion: "Diagnosis",
            description: "Finds the cause with evidence rather than guessing",
            weight: 3,
            originalScore: 2,
            score: 3,
            rationale: "Checks the network log and server logs before changing code; misses the race on the server side at first.",
            evidence: ["I'd open the network tab and see if two POSTs go out"],
            override: {
              id: "ov-1",
              questionId: "fs-junior-002",
              questionNumber: 1,
              criterion: "Diagnosis",
              originalScore: 2,
              newScore: 3,
              reason: "The follow-up answer covered server logs, which the scorer missed.",
              by: FIXTURE_ADMIN.email,
              at: at(120),
            },
          },
          {
            criterion: "Fix on both sides",
            description: "Prevents duplicates in the browser and on the server",
            weight: 2,
            originalScore: 3,
            score: 3,
            rationale: "Disables the button while pending and adds an idempotency key on the server.",
            evidence: ["an idempotency key so the server ignores the second one"],
            override: null,
          },
          {
            criterion: "Communication",
            description: "Explains the steps in a clear order",
            weight: 1,
            originalScore: 2,
            score: 2,
            rationale: "Clear but jumps between client and server.",
            evidence: [],
            override: null,
          },
        ],
        originalPercent: 58.3,
        percent: 70.8,
        strengths: ["Starts from evidence", "Knows idempotency keys"],
        gaps: ["Did not mention a unique constraint in the database"],
        model: "openai/gpt-oss-120b",
        promptVersion: "scorer-v1",
        promptHash: "9f2c4e71ab03d5e8c6f1a2b49d7e0c35",
      },
      {
        id: "gen-x-1",
        number: 2,
        source: "tailored",
        text: "You mentioned a fake parcel tracker with a job queue. What happens to a status update if the worker crashes halfway through?",
        reportState: "ok",
        attempts: 1,
        criteria: [
          {
            criterion: "Reasoning",
            description: "Explains the trade-off",
            weight: 2,
            originalScore: 2,
            score: 2,
            rationale: "Knows messages can be retried but is unsure about acknowledgements.",
            evidence: ["the job would go back on the queue I think"],
            override: null,
          },
          {
            criterion: "Failure handling",
            description: "Covers what goes wrong",
            weight: 1,
            originalScore: 1,
            score: 1,
            rationale: "Does not consider duplicate processing after a retry.",
            evidence: [],
            override: null,
          },
        ],
        originalPercent: 41.7,
        percent: 41.7,
        strengths: ["Honest about what they don't know"],
        gaps: ["Retries and duplicates", "Acknowledgement timing"],
        model: "openai/gpt-oss-120b",
        promptVersion: "scorer-v1",
        promptHash: "9f2c4e71ab03d5e8c6f1a2b49d7e0c35",
      },
      {
        id: "fs-junior-004",
        number: 3,
        source: "bank",
        text: "How would you decide whether some data belongs in the URL, in component state or on the server?",
        reportState: "pending_retry",
        attempts: 2,
        criteria: [],
        originalPercent: null,
        percent: null,
        strengths: [],
        gaps: [],
        model: null,
        promptVersion: null,
        promptHash: null,
      },
    ],
    transcript: [
      { id: "t1", role: "interviewer", label: "intro", questionId: "intro", questionNumber: null, text: "Hi, I'm the AI interviewer. To start, tell me about the stack you use most and something you built recently.", at: at(0), answerMs: null, highlights: [], why: { decision: "intro", reason: null, quality: null, source: "fixed" } },
      { id: "t2", role: "candidate", label: "intro", questionId: "intro", questionNumber: null, text: "Mostly FakeScript with a small FakeDB back end. Lately I built a parcel tracker with a job queue for status updates.", at: at(1, 30), answerMs: 90_000, highlights: [] },
      { id: "t3", role: "interviewer", label: "question", questionId: "fs-junior-002", questionNumber: 1, text: "A form on your site sometimes saves twice when people double-click Submit. How would you find out why and stop it happening?", at: at(2), answerMs: null, highlights: [], why: { decision: "next_question", reason: "Intro covered the stack and one project.", quality: null, source: "fixed" }, latency: { firstSentenceMs: 412, endDetectMs: 1180, endToReplyStartMs: 1340, endToReplyEndMs: 6900, fallbacks: 0 } },
      { id: "t4", role: "candidate", label: "question", questionId: "fs-junior-002", questionNumber: 1, text: "First I'd open the network tab and see if two POSTs go out. If they do, I'd disable the button while it's saving, and add an idempotency key so the server ignores the second one.", at: at(4, 10), answerMs: 130_000, highlights: ["I'd open the network tab and see if two POSTs go out", "an idempotency key so the server ignores the second one"] },
      { id: "t5", role: "interviewer", label: "follow-up", questionId: "fs-junior-002", questionNumber: 1, text: "And if only one request shows up in the browser, where would you look next?", at: at(4, 20), answerMs: null, highlights: [], why: { decision: "probe_gap", reason: "Covered the browser side well; nothing yet on the server side.", quality: "partial", source: "brain" }, latency: { firstSentenceMs: 455, endDetectMs: 920, endToReplyStartMs: 1080, endToReplyEndMs: 4200, fallbacks: 0 } },
      { id: "t6", role: "candidate", label: "follow-up", questionId: "fs-junior-002", questionNumber: 1, text: "Then the server logs, to see whether the handler ran twice, maybe a retry from a proxy.", at: at(5, 40), answerMs: 80_000, highlights: [] },
      { id: "t7", role: "interviewer", label: "question", questionId: "gen-x-1", questionNumber: 2, text: "You mentioned a parcel tracker with a job queue. What happens to a status update if the worker crashes halfway through?", at: at(6), answerMs: null, highlights: [], why: { decision: "move_on", reason: "Diagnosis is clearly shown; the tailored queue question tests an untested area.", quality: "strong", source: "brain" }, latency: { firstSentenceMs: 398, endDetectMs: 900, endToReplyStartMs: 1010, endToReplyEndMs: 7400, fallbacks: 0 } },
      { id: "t8", role: "candidate", label: "clarification", questionId: "gen-x-1", questionNumber: 2, text: "Sorry, could you repeat that?", at: at(6, 40), answerMs: 40_000, highlights: [] },
      { id: "t9", role: "interviewer", label: "clarification", questionId: "gen-x-1", questionNumber: 2, text: "Of course. If the worker stops halfway through a status update, what happens to that update?", at: at(6, 45), answerMs: null, highlights: [], why: { decision: "repair", reason: "Asked to repeat: said again in simpler words.", quality: null, source: "brain" }, latency: { firstSentenceMs: 120, endDetectMs: 1500, endToReplyStartMs: 1690, endToReplyEndMs: 5100, fallbacks: 1 } },
      { id: "t10", role: "candidate", label: "clarification", questionId: "gen-x-1", questionNumber: 2, text: "Hmm, the job would go back on the queue I think, once the lock runs out.", at: at(8, 5), answerMs: 80_000, highlights: ["the job would go back on the queue I think"] },
      { id: "t11", role: "interviewer", label: "closing", questionId: null, questionNumber: null, text: "That's everything. Thank you, the team will be in touch.", at: at(41), answerMs: null, highlights: [], why: { decision: "closing", reason: null, quality: null, source: "fixed" } },
    ],
    flags: [{ questionId: "gen-x-1", questionNumber: 2, type: "possible_external_assist", evidence: "once the lock runs out", note: "Phrase reads like documentation; worth a follow-up in person." }],
    integrity: [
      { turnId: "t4", questionNumber: 1, type: "focus_lost", severity: "low", description: "The page lost focus 1 time (about 6 s in total) while this question was open. Client-reported.", at: at(4, 10), counts: { focusLost: 1, pastes: 0, pastedChars: 0 } },
      { turnId: "t10", questionNumber: 2, type: "paste", severity: "medium", description: "Text was pasted 1 time (about 42 characters, 58% of the answer). Client-reported.", at: at(8, 5), counts: { focusLost: 0, pastes: 1, pastedChars: 42 } },
      { turnId: "t10", questionNumber: 2, type: "long_gap", severity: "low", description: "About 5 minutes passed between the question and this answer.", at: at(8, 5), counts: { focusLost: 0, pastes: 1, pastedChars: 42 } },
    ],
    overrides: [
      {
        id: "ov-1",
        questionId: "fs-junior-002",
        questionNumber: 1,
        criterion: "Diagnosis",
        originalScore: 2,
        newScore: 3,
        reason: "The follow-up answer covered server logs, which the scorer missed.",
        by: FIXTURE_ADMIN.email,
        at: at(120),
      },
    ],
    profile: { stack: ["FakeScript", "FakeDB", "Queue"], yearsExperience: 2, projects: ["A parcel tracker with a job queue"], summary: "Junior full-stack developer who builds small FakeScript apps and is learning about queues." },
    resumeClaims: [],
    memoryNotes: [
      { questionId: "fs-junior-002", questionNumber: 1, note: "Good instinct to check the network tab; added server logs after a nudge." },
      { questionId: "gen-x-1", questionNumber: 2, note: "Unsure about acknowledgements; asked for a repeat." },
    ],
    conversation: {
      difficulty: 1,
      notes: [
        { kind: "adaptation", questionNumber: 1, note: "Follow-up difficulty raised (0 to 1) after a strong answer.", at: at(5, 40) },
        { kind: "comfort", questionNumber: 2, note: "Nervousness cues noticed; no comfort line (one per two questions).", at: at(8, 5) },
        { kind: "skip", questionNumber: 6, note: "Skipped 1 tailored question(s): the skill was already clearly shown and time was short.", at: at(30) },
      ],
      latency: { replies: 4, firstSentenceP50: 398, firstSentenceP90: 455, endToReplyStartP50: 1080, endToReplyStartP90: 1690 },
    },
  };
}
