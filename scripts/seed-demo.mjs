// Sample data for the admin dashboard. FAKE DATA ONLY: invented names, emails at example.test,
// every row marked is_demo = true.
//
//   npm run seed:demo         clears earlier sample rows, then inserts ~12 sample candidates + visits
//   npm run seed:demo:clear   removes only is_demo rows (interviews cascade to turns/reports/overrides)
//
// Safety: uses ONLY the DATABASE_URL written in this project's .env.local (an exported environment
// variable cannot point it elsewhere), refuses to run with NODE_ENV=production, on Vercel or in CI,
// and is never called from a startup path. Prints only OK/FAIL lines, never the connection string.
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import postgres from "postgres";

const CLEAR_ONLY = process.argv.includes("--clear");

if (process.env.NODE_ENV === "production" || process.env.VERCEL || process.env.CI) {
  console.log("FAIL seed: refusing to run in production, on Vercel or in CI");
  process.exit(1);
}
if (!existsSync(".env.local")) {
  console.log("FAIL seed: run from the project folder (needs .env.local)");
  process.exit(1);
}
const DATABASE_URL = parseEnv(readFileSync(".env.local", "utf8")).DATABASE_URL?.trim();
if (!DATABASE_URL) {
  console.log("FAIL seed: DATABASE_URL is empty in .env.local");
  process.exit(1);
}

// ---------- Deterministic randomness ----------

let state = 20261203;
const rand = () => {
  state = (state * 1664525 + 1013904223) % 4294967296;
  return state / 4294967296;
};
const pick = (xs) => xs[Math.floor(rand() * xs.length)];
const int = (a, b) => a + Math.floor(rand() * (b - a + 1));

// ---------- Question bank (read from the JSON files the app uses) ----------

const bank = Object.fromEntries(
  ["frontend", "backend", "fullstack", "behavioral", "devops", "resume"].map((t) => [
    t,
    JSON.parse(readFileSync(`src/ai-screening/data/${t}.json`, "utf8")),
  ]),
);
const LEVELS = ["intern", "junior", "mid", "senior"];

function bankQuestions(track, level, n) {
  const qs = bank[track].questions;
  const order = [level, ...LEVELS.filter((l) => l !== level).sort((a, b) => Math.abs(LEVELS.indexOf(a) - LEVELS.indexOf(level)) - Math.abs(LEVELS.indexOf(b) - LEVELS.indexOf(level)))];
  const out = [];
  for (const l of order) for (const q of qs) if (q.level === l && out.length < n) out.push(q);
  return out;
}

const fill = (s, v) => s.replace(/\{\{(claim|project)\}\}/g, (_, k) => v[k]);
function fillTemplate(q, v) {
  return {
    ...q,
    text: fill(q.text, v),
    rubric: q.rubric.map((r) => ({ ...r, description: fill(r.description, v) })),
    keyPoints: q.keyPoints.map((k) => fill(k, v)),
    followUps: q.followUps.map((k) => fill(k, v)),
  };
}

/** Tailored questions in the same shape planQuestions stores. */
function tailoredQuestions(interviewId, c) {
  const p = c.project;
  const templates = [
    {
      text: `You mentioned ${p}. What was the hardest bug you hit there, and how did you track it down?`,
      keyPoints: ["I reproduced it first with a small test case", "I added logging around the failing step", "The fix was small once the cause was clear", "I wrote a test so it would not come back"],
    },
    {
      text: `If ${p} suddenly had ten times the users, what would break first, and what would you change?`,
      keyPoints: ["The database queries would be the first bottleneck", "I would add an index and cache the hot reads", "I would measure before changing anything", "Background jobs would need a proper queue"],
    },
    {
      text: `In ${p}, how did you decide what to test, and what did you leave untested on purpose?`,
      keyPoints: ["I tested the parts where a bug would cost the most", "Pure logic got unit tests", "I skipped testing simple glue code", "One end-to-end test covered the main flow"],
    },
    {
      text: `Walk me through one design decision in ${p} you would make differently today.`,
      keyPoints: ["I would keep the data model simpler", "I chose that because of a deadline", "The trade-off was speed now against cleanup later", "Today I would write the decision down"],
    },
  ];
  return templates.map((t, n) => ({
    id: `gen-${interviewId}-${n + 1}`,
    trackId: c.track,
    level: c.level,
    text: t.text,
    rubric: [
      { criterion: "Reasoning", description: "Explains why, not only what", weight: 2 },
      { criterion: "Ownership", description: "Is clear about their own part in the work", weight: 2 },
      { criterion: "Concreteness", description: "Uses specific details from the project", weight: 1 },
    ],
    keyPoints: t.keyPoints,
    followUps: ["What would you measure to know it worked?", "Who else was involved in that decision?"],
    maxFollowUps: 2,
    requiresResume: false,
  }));
}

// ---------- Candidates (invented) ----------

const PEOPLE = [
  // name, track, level, status, startedDaysAgo, quality 0-1, stack, project, stop index (abandoned / in progress)
  ["Ines Halvorsen", "frontend", "mid", "completed", 1, 0.78, ["React", "TypeScript", "CSS"], "a booking widget for a small dental clinic", null],
  ["Tomasz Ebbeling", "backend", "senior", "in_progress", 0, 0.7, ["Go", "Postgres", "Redis"], "an invoice export service", 2],
  ["Aiyana Okafor-Lind", "fullstack", "junior", "completed", 3, 0.6, ["Next.js", "Prisma", "SQLite"], "a parcel tracker with a job queue", null],
  ["Pell Marchetti", "behavioral", "intern", "abandoned", 4, 0.45, ["Python"], "a club membership spreadsheet tool", 3],
  ["Saoirse Vantongeren", "devops", "mid", "completed", 6, 0.84, ["Terraform", "Kubernetes", "AWS"], "a blue-green deploy pipeline", null],
  ["Kenji Albrecht-Moss", "frontend", "junior", "abandoned", 8, 0.5, ["Vue", "JavaScript"], "a recipe search page", -1],
  ["Mireille Oduya", "resume", "junior", "completed", 10, 0.55, ["Java", "Spring"], "a library loans system", null],
  ["Dov Ranasinghe", "backend", "mid", "completed", 13, 0.66, ["Node.js", "Postgres"], "a webhook relay", null],
  ["Lucía Brennagh", "fullstack", "senior", "abandoned", 17, 0.62, ["Rails", "React"], "a volunteer scheduling app", 5],
  ["Oskar Thandeka", "behavioral", "junior", "completed", 20, 0.74, ["C#"], "an internal timesheet app", null],
  ["Hollis Varga-Ito", "devops", "intern", "in_progress", 0, 0.48, ["Docker", "GitHub Actions"], "a home-lab monitoring stack", 0],
  ["Wren Castellano", "frontend", "senior", "completed", 26, 0.9, ["React", "TypeScript", "Playwright"], "a design system for a ticketing site", null],
];
// Signed in but never started (for the funnel).
const BROWSERS = ["Ama Lindqvist", "Bertil Osei", "Cato Fairweather", "Dalia Ruokonen", "Emeric Bassi", "Fen Achebe-Ward", "Gus Wilhelmsen", "Hana Ferreira-Cole", "Ivo Kastrati", "Jolene Mbatha"];

const slug = (n) => n.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z]+/g, ".").replace(/^\.|\.$/g, "");
const email = (n) => `${slug(n)}@example.test`;

// ---------- Text ----------

const OPENERS = ["Okay, so", "Right.", "Good question.", "Let me think.", "So in practice,", "From what I've done,"];
const BRIDGES = (project) => [
  `In ${project} I ran into exactly this.`,
  `When I built ${project} this came up early.`,
  `I learned this the hard way on ${project}.`,
  `On ${project} we handled it roughly like that.`,
];
const HEDGES = ["I think.", "I'm not completely sure about that part.", "That's how I'd start, anyway.", ""];
const sentence = (s) => {
  const t = s.trim().replace(/[.]+$/, "");
  return `${t[0].toUpperCase()}${t.slice(1)}.`;
};

function answerFor(q, c, quality) {
  const n = Math.max(1, Math.min(q.keyPoints.length, Math.round(quality * q.keyPoints.length + (rand() - 0.5))));
  const points = q.keyPoints.slice(0, n).map(sentence);
  const parts = [pick(OPENERS), points[0], pick(BRIDGES(c.project)), ...points.slice(1)];
  if (quality < 0.6) parts.push(pick(HEDGES));
  return { text: parts.filter(Boolean).join(" "), evidence: points };
}

const RATIONALE = [
  "Not addressed in the answer.",
  "Touches on it briefly without detail.",
  "Partly covered; stays general.",
  "Solid, with one gap.",
  "Covers this fully with a concrete example.",
];

function reportFor(q, quality, evidence, flags = []) {
  const criteria = q.rubric.map((r, k) => {
    const score = Math.max(0, Math.min(4, Math.round(quality * 4 + (rand() - 0.5) * 1.4)));
    return {
      criterion: r.criterion,
      score,
      evidence: score >= 2 && evidence[k % evidence.length] ? [evidence[k % evidence.length]] : [],
      rationale: RATIONALE[score],
    };
  });
  const total = q.rubric.reduce((s, r) => s + r.weight, 0);
  const percent = Math.round((q.rubric.reduce((s, r, k) => s + r.weight * criteria[k].score, 0) / total / 4) * 1000) / 10;
  return {
    report: {
      questionId: q.id,
      criteria,
      strengths: quality > 0.6 ? ["Clear structure", "Grounded in their own project"].slice(0, quality > 0.8 ? 2 : 1) : ["Honest about gaps"],
      gaps: quality < 0.8 ? ["Little on failure cases", "Could quantify the impact"].slice(0, quality < 0.55 ? 2 : 1) : [],
      flags,
      promptVersion: "scorer-v1",
      promptHash: "4c1d0e9a7b2f86e3d5a0c9b18e7f2a64d3c5b1e0",
      model: "openai/gpt-oss-120b",
    },
    percent,
  };
}

const INTRO_TEXT =
  "Hi, I'm an AI interviewer, and I'll be running this conversation. To start, which tech stack do you mainly work with, and what have you built recently?";
const ACKS = ["Thanks for walking me through that.", "Got it, thank you.", "Thanks, that's clear.", "Appreciate the detail.", "Okay, thank you."];
const CLOSING = "That's the end of the interview. Thank you, the team will be in touch.";

// ---------- Build rows ----------

const NOW = Date.now();
const MIN = 60_000;
const DAY = 86_400_000;

function build() {
  const users = [];
  const interviews = [];
  const turns = [];
  const reports = [];
  const overrides = [];
  const visits = [];

  PEOPLE.forEach(([name, track, level, status, daysAgo, quality, stack, project, stopAt], idx) => {
    const userId = randomUUID();
    const interviewId = randomUUID();
    const c = { name, track, level, project };
    const start =
      status === "in_progress" ? NOW - int(4, 9) * MIN : NOW - daysAgo * DAY - int(1, 9) * 60 * MIN;
    users.push({
      id: userId,
      email: email(name),
      name,
      first_login_at: new Date(start - 3 * MIN),
      last_login_at: new Date(start - 3 * MIN),
      consent_at: new Date(start - 3 * MIN),
    });

    // 4 bank + 4 tailored, interleaved B G B G.
    let bankQs = bankQuestions(track, level, 4);
    let resumeClaims = null;
    if (track === "resume") {
      const claims = [
        { claim: "Reduced loan processing time by 40%", project: "Library Loans" },
        { claim: "Led the move from paper forms to an online catalogue", project: "Library Loans" },
      ];
      const fills = {};
      bankQs = bankQs.map((q, k) => {
        const v = claims[k % claims.length];
        fills[q.id] = v;
        return fillTemplate(q, v);
      });
      resumeClaims = { claims, fills };
    }
    const gen = tailoredQuestions(interviewId, c);
    const ordered = [];
    for (let k = 0; k < 4; k++) ordered.push(bankQs[k], gen[k]);

    const intro = stopAt === -1 || (status === "in_progress" && stopAt === 0 && idx % 2 === 0);
    const lastIndex = status === "completed" ? 8 : intro ? 0 : stopAt;
    let t = start;
    const turn = (role, kind, questionId, text, extra = {}) => {
      turns.push({ id: randomUUID(), interview_id: interviewId, question_id: questionId, role, kind, text, created_at: new Date(t), ...extra });
    };

    // Intro
    turn("interviewer", "main", "intro", INTRO_TEXT);
    if (!intro) {
      t += int(60, 120) * 1000;
      turn("candidate", "main", "intro", `Mostly ${stack.join(", ")}. Recently I worked on ${project}, which I mostly built myself, end to end.`);
    }

    const memory = {};
    let flagged = 0;
    for (let k = 0; k < (intro ? 0 : Math.min(lastIndex + 1, 8)); k++) {
      const q = ordered[k];
      const qQuality = Math.max(0.1, Math.min(1, quality + (rand() - 0.5) * 0.3));
      t += int(10, 25) * 1000;
      turn("interviewer", "main", q.id, k === 0 ? `Thanks, that's helpful context. Let's get into the questions.\n\nFirst question: ${q.text}` : `${pick(ACKS)}\n\nNext question: ${q.text}`);
      const stoppedHere = status !== "completed" && k === lastIndex;
      if (stoppedHere) break; // stopped before answering this one

      if (k === 3 && quality < 0.6) {
        t += int(20, 50) * 1000;
        turn("candidate", "clarification", q.id, "Sorry, could you say that another way?");
        t += 5000;
        turn("interviewer", "clarification", q.id, `Of course. ${q.text}`);
      }
      const a = answerFor(q, c, qQuality);
      const answerMs = int(70, 260) * 1000;
      t += answerMs;
      // Integrity signals on some answers (advisory, admin-only).
      let signals = null;
      let integrity = null;
      if ((idx + k) % 5 === 0 || (quality < 0.6 && k === 2)) {
        const pasted = k % 2 === 0 ? Math.min(a.text.length, int(40, 160)) : 0;
        const focus = int(1, 4);
        signals = { answerMs, focusLostCount: focus, focusLostMs: focus * int(3, 12) * 1000, focusEvents: [], pasteCount: pasted ? 1 : 0, pastedChars: pasted, typedChars: a.text.length - pasted };
        integrity = [
          { type: "focus_lost", severity: focus >= 3 ? "medium" : "low", description: `The page lost focus ${focus} time${focus === 1 ? "" : "s"} (about ${Math.round(signals.focusLostMs / 1000)} s in total) while this question was open. Client-reported.` },
        ];
        if (pasted) {
          const share = Math.round((pasted / a.text.length) * 100);
          integrity.push({ type: "paste", severity: pasted >= 40 ? "medium" : "low", description: `Text was pasted 1 time (about ${pasted} characters, ${share}% of the answer). Client-reported.` });
        }
      }
      turn("candidate", "main", q.id, a.text, { signals, integrity });

      if (qQuality < 0.75 && q.followUps[0] && k % 2 === 0) {
        t += int(8, 15) * 1000;
        turn("interviewer", "followup", q.id, q.followUps[0]);
        t += int(50, 150) * 1000;
        const extra = q.keyPoints[Math.min(q.keyPoints.length - 1, 2)];
        turn("candidate", "followup", q.id, `${sentence(extra)} I'd also check it with a quick test before shipping.`);
      } else if (qQuality < 0.4) {
        t += 8000;
        turn("candidate", "main", q.id, "I'm not sure, honestly.");
        t += 6000;
        turn("interviewer", "reask", q.id, `No problem. Think of a simpler case: ${q.followUps[1] ?? q.text}`);
        t += int(40, 90) * 1000;
        turn("candidate", "reask", q.id, `${sentence(q.keyPoints[0])} That's the part I'd focus on.`);
      }

      // Report (a couple stay pending to show the retry state).
      const flags = [];
      if (flagged === 0 && ((idx === 2 && k === 3) || (idx === 6 && k === 1))) {
        flags.push(
          idx === 2
            ? { type: "possible_external_assist", evidence: a.evidence[0], note: "Wording reads like documentation; worth a follow-up in person." }
            : { type: "off_topic", evidence: a.text.slice(0, 60), note: "Drifted to a different project for part of the answer." },
        );
        flagged++;
      }
      const pendingHere = (idx === 2 && k === 5) || (idx === 7 && k === 6);
      if (pendingHere) {
        reports.push({ interview_id: interviewId, question_id: q.id, status: idx === 7 ? "failed" : "pending_retry", report: null, overall_percent: null, attempts: idx === 7 ? 5 : 2, created_at: new Date(t) });
      } else {
        const r = reportFor(q, qQuality, a.evidence, flags);
        reports.push({ interview_id: interviewId, question_id: q.id, status: "ok", report: r.report, overall_percent: r.percent, attempts: 1, created_at: new Date(t) });
        // Human overrides on two candidates.
        if ((idx === 0 && k === 1) || (idx === 7 && k === 2)) {
          const crit = r.report.criteria[0];
          overrides.push({
            interview_id: interviewId,
            question_id: q.id,
            criterion: crit.criterion,
            original_score: crit.score,
            new_score: Math.min(4, crit.score + 1),
            reason: idx === 0 ? "The follow-up covered the missing case; the scorer missed it." : "Strong answer in context of the level asked.",
            by_email: "reviewer@example.test",
            created_at: new Date(t + 2 * DAY > NOW ? NOW - 30 * MIN : t + 2 * DAY),
          });
        }
      }
      memory[q.id] = qQuality > 0.7 ? "Confident, concrete examples from their own project." : qQuality > 0.5 ? "Reasonable answer, a bit general in places." : "Unsure; needed a nudge to get going.";
    }

    const completed = status === "completed";
    if (completed) {
      t += 10_000;
      turn("interviewer", "main", null, `${pick(ACKS)} ${CLOSING}`);
    }
    const lastActivity = new Date(t);
    interviews.push({
      id: interviewId,
      user_id: userId,
      track_id: track,
      level,
      status,
      stage: intro ? "intro" : "core",
      question_ids: intro ? [] : ordered.map((q) => q.id),
      current_index: completed ? 7 : intro ? 0 : lastIndex,
      followups_used: 0,
      resume_claims: resumeClaims,
      candidate_profile: intro
        ? null
        : { stack, yearsExperience: { intern: 0, junior: 2, mid: 4, senior: 8 }[level], projects: [project], summary: `${level[0].toUpperCase()}${level.slice(1)} ${track} candidate who mostly works with ${stack[0]}.` },
      generated_questions: intro ? null : gen,
      memory_notes: memory,
      started_at: new Date(start),
      finished_at: completed ? lastActivity : status === "abandoned" ? new Date(t + 15 * MIN) : null,
      last_activity_at: status === "in_progress" ? new Date(NOW - int(1, 3) * MIN) : lastActivity,
    });
  });

  BROWSERS.forEach((name, k) => {
    const at = new Date(NOW - int(0, 29) * DAY - int(0, 20) * 60 * MIN);
    users.push({ id: randomUUID(), email: email(name), name, first_login_at: at, last_login_at: at, consent_at: at });
    void k;
  });

  // Visits: ~170 anonymous visitors over 30 days, some returning.
  const anon = Array.from({ length: 170 }, () => randomUUID());
  for (let d = 0; d < 30; d++) {
    const n = int(4, 13) + (d % 7 === 1 ? 6 : 0);
    for (let k = 0; k < n; k++) {
      const id = rand() < 0.25 ? pick(anon.slice(0, 30)) : pick(anon);
      visits.push({ anon_id: id, path: pick(["/", "/", "/sign-in", "/start"]), referrer: null, created_at: new Date(NOW - d * DAY - int(0, 23 * 60) * MIN) });
    }
  }
  return { users, interviews, turns, reports, overrides, visits };
}

// ---------- Run ----------

const sql = postgres(DATABASE_URL, { prepare: false, max: 1, connect_timeout: 15, onnotice: () => {} });

async function clear(tx) {
  const i = await tx`delete from interviews where is_demo returning id`;
  const u = await tx`delete from users u where u.is_demo and not exists (select 1 from interviews i where i.user_id = u.id) returning id`;
  const v = await tx`delete from visits where is_demo returning id`;
  return { interviews: i.length, users: u.length, visits: v.length };
}

try {
  if (CLEAR_ONLY) {
    const n = await sql.begin((tx) => clear(tx));
    console.log(`OK   seed:demo:clear removed ${n.interviews} interviews, ${n.users} users, ${n.visits} visits (sample rows only)`);
  } else {
    const data = build();
    await sql.begin(async (tx) => {
      await clear(tx);
      for (const u of data.users) await tx`insert into users ${tx({ ...u, is_demo: true })}`;
      for (const i of data.interviews) {
        await tx`insert into interviews ${tx({
          ...i,
          is_demo: true,
          question_ids: tx.json(i.question_ids),
          resume_claims: i.resume_claims ? tx.json(i.resume_claims) : null,
          candidate_profile: i.candidate_profile ? tx.json(i.candidate_profile) : null,
          generated_questions: i.generated_questions ? tx.json(i.generated_questions) : null,
          memory_notes: tx.json(i.memory_notes),
        })}`;
      }
      // One row at a time keeps turns.seq in conversation order.
      for (const t of data.turns) {
        await tx`insert into turns ${tx({ ...t, signals: t.signals ? tx.json(t.signals) : null, integrity: t.integrity ? tx.json(t.integrity) : null })}`;
      }
      for (const r of data.reports) {
        await tx`insert into question_reports ${tx({
          ...r,
          report: r.report ? tx.json(r.report) : null,
          model: r.status === "ok" ? "openai/gpt-oss-120b" : null,
          prompt_version: r.status === "ok" ? "scorer-v1" : null,
          prompt_hash: r.status === "ok" ? r.report.promptHash : null,
          updated_at: r.created_at,
        })}`;
      }
      for (const o of data.overrides) await tx`insert into overrides ${tx(o)}`;
      for (let k = 0; k < data.visits.length; k += 200) {
        await tx`insert into visits ${tx(data.visits.slice(k, k + 200).map((v) => ({ ...v, is_demo: true })))}`;
      }
    });
    console.log(
      `OK   seed:demo inserted ${data.interviews.length} interviews, ${data.users.length} users, ${data.turns.length} turns, ${data.reports.length} reports, ${data.overrides.length} overrides, ${data.visits.length} visits (all is_demo)`,
    );
  }
} catch (e) {
  console.log(`FAIL seed code=${e?.code ?? "unknown"} ${e?.code ? "" : String(e?.message ?? "").slice(0, 120)}`);
  process.exitCode = 1;
} finally {
  await sql.end({ timeout: 5 });
}
