// Admin dashboard: access guard, funnel aggregates, overrides, retry, delete cascade, audit, CSV,
// pagination caps, and the candidate API staying free of admin fields. Fake data only (example.test).
import { afterEach, describe, expect, it, vi } from "vitest";
import { getQuestionById, type QuestionReport } from "@/ai-screening";
import { buildFunnelSteps, highlightSegments, progressInfo } from "@/lib/admin/format";
import type { IntegritySignal } from "@/lib/integrity";
import { csvCell, toCsv } from "@/server/admin/csv";
import { adminFrom, adminGate, devGate, isDevPreviewPublic } from "@/server/admin/gate";
import { adminRoute, isSameOrigin, requireAdminPage } from "@/server/admin/guard";
import { MemoryAdminRepo } from "@/server/admin/memory-repo";
import { MAX_PAGE_SIZE, parseListQuery } from "@/server/admin/query";
import {
  deleteCandidate,
  exportCandidatesCsv,
  getCandidateDetail,
  getOverview,
  listCandidates,
  overrideCriterion,
  retryScoring,
  type AdminDeps,
} from "@/server/admin/service";
import { parseAdminEmails } from "@/server/auth/admin";
import { HttpError } from "@/server/http";
import type { InterviewRecord } from "@/server/interview/repo";
import { CANDIDATE_RESPONSE_FIELDS } from "@/server/interview/public";
import { submitAnswer } from "@/server/interview/service";
import { LONG_ANSWER, allKeys, makeDeps, newKey, startCore } from "./helpers";

const ADMIN = "admin@example.test";
const limitOf = (n: number) => ({ name: `test-${n}`, windowMs: 3_600_000, perUser: n, perIp: n });
const admins = parseAdminEmails(ADMIN);
const adminUser = { id: "u-admin", email: "Admin@Example.test", emailVerified: true, consented: true, name: "Ada Admin" };
const plainUser = { id: "u-1", email: "someone@example.test", emailVerified: true, consented: true };

// Fixed "now" for the admin service; interview fixtures are placed relative to it.
const NOW = new Date(Date.UTC(2026, 11, 1, 12, 0, 0));
const H = 3_600_000;
const D = 24 * H;
const at = (msAgo: number) => new Date(NOW.getTime() - msAgo);

function harness() {
  const h = makeDeps();
  const admin = new MemoryAdminRepo(h.repo);
  const deps: AdminDeps = { admin, interview: { ...h.deps, now: () => NOW }, now: () => NOW };
  return { ...h, admin, deps };
}

let fixtureN = 0;
function addInterview(admin: MemoryAdminRepo, over: Partial<InterviewRecord> & { userId: string }, demo = false): InterviewRecord {
  const id = `22222222-2222-4222-8222-${String(++fixtureN).padStart(12, "0")}`;
  const rec: InterviewRecord = {
    id,
    trackId: "frontend",
    level: "junior",
    status: "completed",
    stage: "core",
    questionIds: ["fe-junior-001"],
    currentIndex: 1,
    followupsUsed: 0,
    resumeClaims: null,
    candidateProfile: null,
    generatedQuestions: null,
    memoryNotes: {},
    brainState: null,
    startedAt: at(2 * H),
    finishedAt: at(H),
    lastActivityAt: at(H),
    ...over,
  };
  admin.interviews.interviews.set(id, rec);
  if (demo) admin.demoInterviews.add(id);
  return rec;
}

function report(questionId: string, scores: number[], flags: QuestionReport["flags"] = []): QuestionReport {
  const q = getQuestionById(questionId)!;
  return {
    questionId,
    criteria: q.rubric.map((r, k) => ({
      criterion: r.criterion,
      score: scores[k] ?? 0,
      evidence: ["loading and empty should look different"],
      rationale: "Fake rationale.",
    })),
    strengths: ["Clear structure"],
    gaps: ["Little on retries"],
    flags,
    promptVersion: "scorer-v1",
    promptHash: "abc123",
    model: "score-model",
  };
}

function addReport(admin: MemoryAdminRepo, interviewId: string, questionId: string, r: QuestionReport | null, status: "ok" | "pending_retry" | "failed" = "ok", attempts = 1) {
  admin.interviews.reports.set(`${interviewId}|${questionId}`, {
    interviewId,
    questionId,
    status,
    report: r,
    overallPercent: null,
    model: "score-model",
    promptVersion: "scorer-v1",
    promptHash: "abc123",
    promptTokens: 0,
    completionTokens: 0,
    attempts,
    updatedAt: NOW,
  });
}

function addTurns(admin: MemoryAdminRepo, interviewId: string, questionId: string, answer: string, integrity: IntegritySignal[] = []) {
  const base = { interviewId, questionId, idempotencyKey: null, replyToTurnId: null };
  const repo = admin.interviews;
  const t0 = at(90 * 60_000);
  repo.turns.push({ ...base, id: `t-${interviewId}-${questionId}-q`, seq: repo.turns.length + 1, role: "interviewer", kind: "main", text: "Question text", createdAt: t0 });
  const answerTurn = {
    ...base,
    id: `t-${interviewId}-${questionId}-a`,
    seq: repo.turns.length + 1,
    role: "candidate" as const,
    kind: "main" as const,
    text: answer,
    createdAt: new Date(t0.getTime() + 95_000),
  };
  repo.turns.push(answerTurn);
  if (integrity.length) repo.signals.set(answerTurn.id, { signals: null, integrity });
}

afterEach(() => {
  vi.unstubAllEnvs();
});

// ---------- Access ----------

describe("admin guard", () => {
  it("lets only verified ADMIN_EMAILS through (case-insensitive)", () => {
    expect(adminFrom(adminUser, admins)?.email).toBe("admin@example.test");
    expect(adminFrom({ ...adminUser, emailVerified: false }, admins)).toBeNull();
    expect(adminFrom(plainUser, admins)).toBeNull();
    expect(adminFrom(null, admins)).toBeNull();
  });

  it("proxy gate: password page for pages and 404 for APIs without an admin session", () => {
    for (const path of ["/admin", "/admin/", "/admin/candidates", "/admin/candidates/abc"]) {
      expect(adminGate(path, null, false, admins)).toBe("password_page");
      expect(adminGate(path, plainUser, false, admins)).toBe("password_page");
      expect(adminGate(path, adminUser, false, admins)).toBe("next");
      expect(adminGate(path, null, true, admins)).toBe("next");
    }
    for (const path of ["/api/admin/overview", "/api/admin/interviews/x/retry"]) {
      expect(adminGate(path, undefined, false, admins)).toBe("not_found_api");
      expect(adminGate(path, plainUser, false, admins)).toBe("not_found_api");
      expect(adminGate(path, adminUser, false, admins)).toBe("next");
      expect(adminGate(path, plainUser, true, admins)).toBe("next");
    }
    expect(adminGate("/administrator", null, false, admins)).toBeNull();
    expect(adminGate("/admin-access", null, false, admins)).toBeNull();
    expect(adminGate("/start", null, true, admins)).toBeNull();
  });

  it("page guard renders the 404 page for non-admins", async () => {
    vi.stubEnv("ADMIN_EMAILS", ADMIN);
    const digest = async (get: () => Promise<unknown>) => {
      try {
        await requireAdminPage(get as never, async () => false);
        return "allowed";
      } catch (e) {
        return (e as { digest?: string }).digest;
      }
    };
    expect(await digest(async () => null)).toBe("NEXT_HTTP_ERROR_FALLBACK;404");
    expect(await digest(async () => plainUser)).toBe("NEXT_HTTP_ERROR_FALLBACK;404");
    expect(await digest(async () => adminUser)).toBe("allowed");
  });

  it("API wrapper: 404 problem for non-admins, 403 cross-origin, 429 over the limit, no stack traces", async () => {
    vi.stubEnv("ADMIN_EMAILS", ADMIN);
    const req = (method = "GET", headers: Record<string, string> = {}) =>
      new Request("http://localhost:3000/api/admin/x", { method, headers: { host: "localhost:3000", ...headers } });
    const ok = async () => ({ ok: true });

    for (const user of [null, plainUser]) {
      const res = await adminRoute(req(), "t", limitOf(10), ok, async () => user);
      expect(res.status).toBe(404);
      expect(res.headers.get("content-type")).toContain("application/problem+json");
    }
    const cross = await adminRoute(req("POST", { origin: "https://evil.example" }), "t", limitOf(10), ok, async () => adminUser);
    expect(cross.status).toBe(403);
    const noOrigin = await adminRoute(req("POST"), "t", limitOf(10), ok, async () => adminUser);
    expect(noOrigin.status).toBe(403);
    const same = await adminRoute(req("POST", { origin: "http://localhost:3000" }), "t", limitOf(10), ok, async () => adminUser);
    expect(same.status).toBe(200);

    const limiter = { ...limitOf(1), name: "once" };
    expect((await adminRoute(req(), "once", limiter, ok, async () => adminUser)).status).toBe(200);
    const limited = await adminRoute(req(), "once", limiter, ok, async () => adminUser);
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBeTruthy();

    vi.spyOn(console, "error").mockImplementation(() => {});
    const boom = await adminRoute(req(), "t", limitOf(10), async () => {
      throw new Error("secret detail at /src/file.ts:12");
    }, async () => adminUser);
    expect(boom.status).toBe(500);
    const text = await boom.text();
    expect(text).not.toContain("secret");
    expect(text).not.toContain("file.ts");
  });

  it("same-origin check blocks cross-site fetches", () => {
    const r = (method: string, headers: Record<string, string>) => new Request("http://x/api/admin/y", { method, headers });
    expect(isSameOrigin(r("GET", { host: "a.test" }))).toBe(true);
    expect(isSameOrigin(r("GET", { host: "a.test", "sec-fetch-site": "cross-site" }))).toBe(false);
    expect(isSameOrigin(r("POST", { host: "a.test", origin: "http://a.test" }))).toBe(true);
    expect(isSameOrigin(r("DELETE", { host: "a.test", origin: "http://b.test" }))).toBe(false);
    expect(isSameOrigin(r("POST", { host: "a.test" }))).toBe(false);
  });

  it("the dev preview is public only outside production", () => {
    expect(isDevPreviewPublic("/dev/admin-preview", "development")).toBe(true);
    expect(isDevPreviewPublic("/dev/admin-preview", "production")).toBe(false);
    expect(isDevPreviewPublic("/dev/other", "development")).toBe(false);
    expect(devGate("/dev/admin-preview", "production")).toBe("not_found_page");
    expect(devGate("/dev/anything", "production")).toBe("not_found_page");
    expect(devGate("/dev/admin-preview", "development")).toBe("next");
    expect(devGate("/developer", "production")).toBeNull();
  });
});

describe("admin route handlers deny non-admins with 404", () => {
  it("every /api/admin handler answers 404 when signed out or not an admin", async () => {
    vi.stubEnv("ADMIN_EMAILS", ADMIN);
    let session: unknown = null;
    vi.doMock("@/server/auth", () => ({ auth: async () => (session ? { user: session } : null) }));
    const id = "22222222-2222-4222-8222-000000000999";
    const params = Promise.resolve({ id });
    const overview = await import("@/app/api/admin/overview/route");
    const candidates = await import("@/app/api/admin/candidates/route");
    const exportRoute = await import("@/app/api/admin/candidates/export/route");
    const detail = await import("@/app/api/admin/interviews/[id]/route");
    const overrides = await import("@/app/api/admin/interviews/[id]/overrides/route");
    const retry = await import("@/app/api/admin/interviews/[id]/retry/route");
    const json = (method: string) =>
      new Request(`http://localhost/api/admin/x`, {
        method,
        headers: { "content-type": "application/json", host: "localhost", origin: "http://localhost" },
        body: method === "GET" ? undefined : "{}",
      });
    for (const user of [null, plainUser, { ...adminUser, emailVerified: false }]) {
      session = user;
      const results = [
        await overview.GET(json("GET")),
        await candidates.GET(json("GET")),
        await exportRoute.GET(json("GET")),
        await detail.GET(json("GET"), { params }),
        await detail.DELETE(json("DELETE"), { params }),
        await overrides.POST(json("POST"), { params }),
        await retry.POST(json("POST"), { params }),
      ];
      expect(results.map((r) => r.status)).toEqual([404, 404, 404, 404, 404, 404, 404]);
    }
    vi.doUnmock("@/server/auth");
  });
});

// ---------- Funnel ----------

describe("overview funnel and unique visitors", () => {
  function seedFunnel() {
    const h = harness();
    const a = h.admin;
    // Visitors: anon-a three times in range, anon-b once in range and once out of range,
    // anon-c only before the range, anon-d is sample data in range.
    a.visits.push(
      { anonId: "anon-a", createdAt: at(1 * H), isDemo: false },
      { anonId: "anon-a", createdAt: at(2 * D), isDemo: false },
      { anonId: "anon-a", createdAt: at(3 * D), isDemo: false },
      { anonId: "anon-b", createdAt: at(1 * D), isDemo: false },
      { anonId: "anon-b", createdAt: at(20 * D), isDemo: false },
      { anonId: "anon-c", createdAt: at(10 * D), isDemo: false },
      { anonId: "anon-d", createdAt: at(1 * D), isDemo: true },
    );
    const u1 = a.addUser({ id: "u1", email: "one@example.test", lastLoginAt: at(H), firstLoginAt: at(H) });
    const u2 = a.addUser({ id: "u2", email: "two@example.test", lastLoginAt: at(2 * D), firstLoginAt: at(15 * D) });
    a.addUser({ id: "u3", email: "three@example.test", lastLoginAt: at(12 * D), firstLoginAt: at(12 * D) });
    const u4 = a.addUser({ id: "u4", email: "four@example.test", lastLoginAt: at(D), firstLoginAt: at(D), isDemo: true });
    addInterview(a, { userId: u1.id, status: "completed", startedAt: at(2 * H), finishedAt: at(H) });
    addInterview(a, { userId: u2.id, status: "abandoned", startedAt: at(2 * D), finishedAt: at(2 * D - H), lastActivityAt: at(2 * D - H) });
    addInterview(a, { userId: u2.id, status: "in_progress", startedAt: at(5 * 60_000), finishedAt: null, lastActivityAt: at(60_000) });
    addInterview(a, { userId: u4.id, status: "completed", startedAt: at(D), finishedAt: at(D - H) }, true);
    return h;
  }

  it("counts unique visitors, sign-ins and interview outcomes in the 7-day range", async () => {
    const h = seedFunnel();
    const o = await getOverview(h.deps, "7d", true);
    expect(o.funnel).toEqual({ visitors: 3, signedIn: 3, started: 4, completed: 2, abandoned: 1, inProgress: 1 });
    expect(o.hasSample).toBe(true);
    const hidden = await getOverview(h.deps, "7d", false);
    expect(hidden.funnel).toEqual({ visitors: 2, signedIn: 2, started: 3, completed: 1, abandoned: 1, inProgress: 1 });
    expect(hidden.recent.every((r) => !r.isDemo)).toBe(true);
  });

  it("all time counts each visitor once", async () => {
    const h = seedFunnel();
    const o = await getOverview(h.deps, "all", true);
    expect(o.funnel.visitors).toBe(4);
    expect(o.funnel.signedIn).toBe(4);
  });

  it("builds conversion between steps and a daily trend with distinct visitors per day", async () => {
    const h = seedFunnel();
    const o = await getOverview(h.deps, "7d", true);
    expect(o.steps.map((s) => [s.key, s.count, s.conversion])).toEqual([
      ["visitors", 3, null],
      ["signedIn", 3, 100],
      ["started", 4, 133.3],
      ["completed", 2, 50],
    ]);
    expect(o.trend).toHaveLength(7);
    const today = o.trend[o.trend.length - 1];
    expect(today.date).toBe("2026-12-01");
    expect(today).toMatchObject({ visitors: 1, started: 2, completed: 1 });
    const yesterday = o.trend.find((p) => p.date === "2026-11-30")!;
    expect(yesterday).toMatchObject({ visitors: 2, started: 1, completed: 1 });
    expect(buildFunnelSteps({ visitors: 0, signedIn: 0, started: 0, completed: 0, abandoned: 0, inProgress: 0 })[1].conversion).toBeNull();
  });
});

// ---------- Scores and overrides ----------

describe("overrides", () => {
  function scored() {
    const h = harness();
    const u = h.admin.addUser({ id: "u1", email: "mara@example.test", name: "Mara Lind" });
    const i = addInterview(h.admin, { userId: u.id, questionIds: ["fe-junior-001", "fe-junior-002"], currentIndex: 2 });
    addReport(h.admin, i.id, "fe-junior-001", report("fe-junior-001", [2, 2, 2]));
    addTurns(h.admin, i.id, "fe-junior-001", "I think loading and empty should look different, and errors need a retry.");
    addReport(h.admin, i.id, "fe-junior-002", null, "pending_retry", 2);
    return { ...h, i };
  }

  it("recomputes the overall with overrides and keeps the original", async () => {
    const { deps, admin, i } = scored();
    const before = await getCandidateDetail(deps, i.id);
    expect(before!.overall).toEqual({ original: 50, current: 50, counted: 1 });

    const res = await overrideCriterion(deps, { email: ADMIN }, i.id, {
      questionId: "fe-junior-001",
      criterion: "State coverage",
      newScore: 4,
      reason: "Covered slow networks in the follow-up.",
    });
    // (3*4 + 2*2 + 2*2) / 7 / 4 = 71.4%
    expect(res.overall).toEqual({ original: 50, current: 71.4 });
    expect(res.override).toMatchObject({ originalScore: 2, newScore: 4, by: ADMIN });

    const after = await getCandidateDetail(deps, i.id);
    const q1 = after!.questions.find((q) => q.id === "fe-junior-001")!;
    const c = q1.criteria.find((x) => x.criterion === "State coverage")!;
    expect(c).toMatchObject({ originalScore: 2, score: 4 });
    expect(c.override?.reason).toContain("slow networks");
    expect(q1.originalPercent).toBe(50);
    expect(q1.percent).toBe(71.4);
    // The stored report is untouched.
    expect(admin.interviews.reports.get(`${i.id}|fe-junior-001`)!.report!.criteria[0].score).toBe(2);

    // A later override wins; both stay in history.
    await overrideCriterion(deps, { email: ADMIN }, i.id, { questionId: "fe-junior-001", criterion: "State coverage", newScore: 1, reason: "Re-read the answer." });
    const again = await getCandidateDetail(deps, i.id);
    expect(again!.overrides).toHaveLength(2);
    expect(again!.overrides.every((o) => o.originalScore === 2)).toBe(true);
    expect(again!.questions[0].criteria[0].score).toBe(1);
    expect(admin.audit.filter((a) => a.action === "override")).toHaveLength(2);
    expect(admin.audit[0]).toMatchObject({ actorEmail: ADMIN, target: i.id, detail: { from: 2, to: 4 } });
  });

  it("rejects unscored questions and unknown criteria", async () => {
    const { deps, i } = scored();
    const code = async (body: Parameters<typeof overrideCriterion>[3]) => {
      try {
        await overrideCriterion(deps, { email: ADMIN }, i.id, body);
        return "ok";
      } catch (e) {
        return (e as HttpError).code;
      }
    };
    const pendingCriterion = getQuestionById("fe-junior-002")!.rubric[0].criterion;
    expect(await code({ questionId: "fe-junior-002", criterion: pendingCriterion, newScore: 3, reason: "Because." })).toBe("not_scored");
    expect(await code({ questionId: "fe-junior-001", criterion: "Made up", newScore: 3, reason: "Because." })).toBe("invalid_input");
    expect(await code({ questionId: "be-mid-001", criterion: "State coverage", newScore: 3, reason: "Because." })).toBe("invalid_input");
  });

  it("detail shows evidence highlights, flags apart from integrity signals, and the scoring-pending state", async () => {
    const h = harness();
    const u = h.admin.addUser({ id: "u1", email: "mara@example.test", name: "Mara Lind" });
    const i = addInterview(h.admin, { userId: u.id, questionIds: ["fe-junior-001", "fe-junior-002"], currentIndex: 2 });
    addReport(h.admin, i.id, "fe-junior-001", report("fe-junior-001", [3, 3, 3], [{ type: "off_topic", evidence: "my cat", note: "Drifted." }]));
    addReport(h.admin, i.id, "fe-junior-002", null, "failed", 5);
    addTurns(h.admin, i.id, "fe-junior-001", "Well, loading and empty should look different. Also my cat.", [
      { type: "paste", severity: "medium", description: "Text was pasted 1 time." },
    ]);
    const d = (await getCandidateDetail(h.deps, i.id))!;
    expect(d.flags).toEqual([{ questionId: "fe-junior-001", questionNumber: 1, type: "off_topic", evidence: "my cat", note: "Drifted." }]);
    expect(d.integrity).toHaveLength(1);
    expect(d.overall.current).toBe(75);
    const answer = d.transcript.find((t) => t.role === "candidate")!;
    expect(answer.answerMs).toBe(95_000);
    expect(answer.highlights).toContain("loading and empty should look different");
    expect(d.questions[1].reportState).toBe("failed");
    expect(highlightSegments(answer.text, answer.highlights).filter((s) => s.mark).map((s) => s.text)).toEqual([
      "loading and empty should look different",
    ]);
  });
});

describe("why this was asked (phase 8b)", () => {
  it("each interviewer turn carries the brain's decision and reason; the advisory panel has the brain's notes", async () => {
    const h = harness();
    h.admin.addUser({ id: "00000000-0000-4000-8000-00000000000a", email: "noor@example.test", name: "Noor Example" });
    const { interviewId } = await startCore(h.deps.interview);
    h.llm.queue(
      "brain",
      JSON.stringify({
        understood: true,
        answer_quality: "partial",
        signals: { nervous: false, claim: null, hostile: false, distress: false, injection: false, sensitive: false },
        decision: "probe_gap",
        reason: "Named a cursor but not how pages stay stable.",
        say: "So pages come from a cursor. What keeps a page stable when new orders arrive?",
      }),
    );
    await submitAnswer(h.deps.interview, "00000000-0000-4000-8000-00000000000a", interviewId, { idempotencyKey: newKey(), text: LONG_ANSWER });
    const d = (await getCandidateDetail(h.deps, interviewId))!;
    const interviewer = d.transcript.filter((t) => t.role === "interviewer");
    expect(interviewer[0].why).toMatchObject({ decision: "intro", source: "fixed" });
    const probe = interviewer.find((t) => t.why?.decision === "probe_gap")!;
    expect(probe.why).toEqual({ decision: "probe_gap", reason: "Named a cursor but not how pages stay stable.", quality: "partial", source: "brain" });
    expect(probe.latency?.firstSentenceMs).toEqual(expect.any(Number));
    expect(d.transcript.filter((t) => t.role === "candidate").every((t) => t.why === undefined && t.latency === undefined)).toBe(true);
    expect(d.conversation.latency?.replies).toBeGreaterThan(0);
    expect(d.conversation.difficulty).toBe(0);
  });

  it("labels every brain decision for admins and never changes a score", async () => {
    const { BRAIN_DECISIONS } = await import("@/ai-screening");
    const { DECISION_LABELS, decisionLabel } = await import("@/lib/admin/format");
    for (const d of BRAIN_DECISIONS) expect(DECISION_LABELS[d]).toBeTruthy();
    expect(decisionLabel("some_new_move")).toBe("Some new move");
  });
});

// ---------- Retry scoring ----------

describe("retry scoring", () => {
  it("re-runs the existing scorer for a pending question and writes an audit row", async () => {
    const h = harness();
    const u = h.admin.addUser({ id: "u1", email: "mara@example.test" });
    const i = addInterview(h.admin, { userId: u.id, questionIds: ["fe-junior-001"], currentIndex: 1 });
    addTurns(h.admin, i.id, "fe-junior-001", LONG_ANSWER);
    addReport(h.admin, i.id, "fe-junior-001", null, "pending_retry", 2);
    const res = await retryScoring(h.deps, { email: ADMIN }, i.id, "fe-junior-001");
    expect(res.status).toBe("ok");
    expect(h.llm.count("scorer")).toBe(1);
    expect(h.admin.interviews.reports.get(`${i.id}|fe-junior-001`)!.status).toBe("ok");
    expect(h.admin.audit).toEqual([expect.objectContaining({ action: "retry_scoring", target: i.id, detail: { questionId: "fe-junior-001", result: "ok" } })]);
    await expect(retryScoring(h.deps, { email: ADMIN }, i.id, "fe-junior-001")).rejects.toMatchObject({ code: "not_pending" });
  });
});

// ---------- Delete ----------

describe("delete candidate", () => {
  function withData() {
    const h = harness();
    const u = h.admin.addUser({ id: "u1", email: "mara@example.test", name: "Mara Lind" });
    const i = addInterview(h.admin, { userId: u.id });
    addTurns(h.admin, i.id, "fe-junior-001", "loading and empty should look different", [{ type: "paste", severity: "low", description: "x" }]);
    addReport(h.admin, i.id, "fe-junior-001", report("fe-junior-001", [2, 2, 2]));
    h.admin.overrides.push({ id: "o1", interviewId: i.id, questionId: "fe-junior-001", criterion: "State coverage", originalScore: 2, newScore: 3, reason: "r", byEmail: ADMIN, createdAt: NOW });
    return { ...h, u, i };
  }

  it("needs the candidate's email typed exactly (case-insensitive) and changes nothing otherwise", async () => {
    const { deps, admin, i } = withData();
    await expect(deleteCandidate(deps, { email: ADMIN }, i.id, "someone-else@example.test")).rejects.toMatchObject({ status: 422, code: "confirm_mismatch" });
    await expect(deleteCandidate(deps, { email: ADMIN }, i.id, "")).rejects.toMatchObject({ code: "confirm_mismatch" });
    expect(admin.interviews.interviews.has(i.id)).toBe(true);
    expect(admin.audit).toHaveLength(0);
  });

  it("hard-deletes the interview, turns, signals, reports, overrides and the now-unused user, with an audit row", async () => {
    const { deps, admin, i, u } = withData();
    const res = await deleteCandidate(deps, { email: ADMIN }, i.id, "  MARA@example.test ");
    expect(res).toEqual({ deletedUser: true });
    expect(admin.interviews.interviews.has(i.id)).toBe(false);
    expect(admin.interviews.turns.filter((t) => t.interviewId === i.id)).toHaveLength(0);
    expect(admin.interviews.signals.size).toBe(0);
    expect([...admin.interviews.reports.values()].filter((r) => r.interviewId === i.id)).toHaveLength(0);
    expect(admin.overrides).toHaveLength(0);
    expect(admin.users.has(u.id)).toBe(false);
    expect(admin.audit).toEqual([expect.objectContaining({ action: "delete_candidate", target: i.id, actorEmail: ADMIN })]);
    // No personal data in the audit row.
    expect(JSON.stringify(admin.audit)).not.toContain("mara");
    expect(await getCandidateDetail(deps, i.id)).toBeNull();
  });

  it("keeps the user row when another interview still references it", async () => {
    const { deps, admin, i, u } = withData();
    addInterview(admin, { userId: u.id, status: "abandoned" });
    expect(await deleteCandidate(deps, { email: ADMIN }, i.id, "mara@example.test")).toEqual({ deletedUser: false });
    expect(admin.users.has(u.id)).toBe(true);
  });
});

// ---------- CSV ----------

describe("CSV export", () => {
  it("neutralizes formula injection and escapes quotes, commas and newlines", () => {
    expect(csvCell("=1+1")).toBe("'=1+1");
    expect(csvCell("+SUM(A1)")).toBe("'+SUM(A1)");
    expect(csvCell("-2+3")).toBe("'-2+3");
    expect(csvCell("@cmd")).toBe("'@cmd");
    expect(csvCell("\tx")).toBe("'\tx");
    expect(csvCell('=HYPERLINK("http://x","y")')).toBe(`"'=HYPERLINK(""http://x"",""y"")"`);
    expect(csvCell("a,b")).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell("line\nbreak")).toBe('"line\nbreak"');
    expect(csvCell(" padded")).toBe('" padded"');
    expect(csvCell(62.5)).toBe("62.5");
    expect(csvCell(null)).toBe("");
    expect(toCsv(["a", "b"], [["=x", 1]])).toBe("﻿a,b\r\n'=x,1\r\n");
  });

  it("exports the filtered rows with neutralized names and writes an audit row", async () => {
    const h = harness();
    const evil = h.admin.addUser({ id: "u1", email: "evil@example.test", name: '=HYPERLINK("http://bad.example","x")' });
    const fine = h.admin.addUser({ id: "u2", email: "fine@example.test", name: "Fine Person" });
    addInterview(h.admin, { userId: evil.id, status: "completed" });
    addInterview(h.admin, { userId: fine.id, status: "abandoned" });
    const { csv, rows } = await exportCandidatesCsv(h.deps, { email: ADMIN }, parseListQuery({ status: "completed" }));
    expect(rows).toBe(1);
    expect(csv).toContain(`"'=HYPERLINK(""http://bad.example"",""x"")"`);
    expect(csv).not.toContain("Fine Person");
    expect(csv.split("\r\n")[0]).toBe("﻿name,email,track,level,status,started_at,last_activity_at,duration_minutes,progress,overall_percent,integrity_signals,ai_flags,sample");
    expect(h.admin.audit).toEqual([expect.objectContaining({ action: "export_csv", target: "candidates", detail: expect.objectContaining({ rows: 1, status: "completed" }) })]);
  });
});

// ---------- Pagination ----------

describe("pagination", () => {
  it("caps the page size and falls back to safe defaults", () => {
    expect(parseListQuery({ pageSize: "1000" }).pageSize).toBe(MAX_PAGE_SIZE);
    expect(parseListQuery({ pageSize: "0" }).pageSize).toBe(1);
    expect(parseListQuery({ pageSize: "abc" }).pageSize).toBe(25);
    expect(parseListQuery({ page: "-3" }).page).toBe(1);
    expect(parseListQuery({ page: ["2", "9"] }).page).toBe(2);
    expect(parseListQuery(new URLSearchParams("status=nope&level=mid&sort=bogus&q=%20mara%20")).status).toBeNull();
    const q = parseListQuery(new URLSearchParams("status=nope&level=mid&sort=bogus&q=%20mara%20"));
    expect(q).toMatchObject({ level: "mid", sort: "started", q: "mara" });
  });

  it("pages with a stable order and clamps past the last page", async () => {
    const h = harness();
    const sameStart = at(3 * H);
    for (let k = 0; k < 7; k++) {
      const u = h.admin.addUser({ id: `u${k}`, email: `p${k}@example.test`, name: `Person ${k}` });
      addInterview(h.admin, { userId: u.id, startedAt: sameStart });
    }
    const page1 = await listCandidates(h.deps, parseListQuery({ pageSize: "3" }));
    const page2 = await listCandidates(h.deps, parseListQuery({ pageSize: "3", page: "2" }));
    const page3 = await listCandidates(h.deps, parseListQuery({ pageSize: "3", page: "3" }));
    const ids = [...page1.rows, ...page2.rows, ...page3.rows].map((r) => r.id);
    expect(new Set(ids).size).toBe(7);
    expect(page1.pageCount).toBe(3);
    // Ties on started_at fall back to id, so the order is the same every time.
    expect((await listCandidates(h.deps, parseListQuery({ pageSize: "3" }))).rows.map((r) => r.id)).toEqual(page1.rows.map((r) => r.id));
    const past = await listCandidates(h.deps, parseListQuery({ pageSize: "3", page: "99" }));
    expect(past.query.page).toBe(3);
    expect(past.rows.map((r) => r.id)).toEqual(page3.rows.map((r) => r.id));
  });
});

// ---------- Progress text ----------

describe("progress", () => {
  it("says where an unfinished interview stopped and how much was left", () => {
    expect(progressInfo({ status: "abandoned", stage: "core", currentIndex: 2, total: 8, round: "tailored" }).text).toBe(
      "Stopped at question 3 of 8, tailored round, 6 left",
    );
    expect(progressInfo({ status: "in_progress", stage: "core", currentIndex: 0, total: 8, round: "bank" }).text).toBe(
      "Now on question 1 of 8, bank round, 8 left",
    );
    expect(progressInfo({ status: "abandoned", stage: "intro", currentIndex: 0, total: 8, round: null }).text).toBe(
      "Stopped in the introduction, 8 questions left",
    );
    expect(progressInfo({ status: "completed", stage: "core", currentIndex: 8, total: 8, round: null }).text).toBe("All 8 questions answered");
  });
});

// ---------- Candidate API stays clean ----------

describe("candidate responses", () => {
  const ADMIN_FIELDS = [
    "isDemo",
    "is_demo",
    "overallPercent",
    "overall",
    "criteria",
    "flags",
    "integrity",
    "signals",
    "overrides",
    "transcript",
    "report",
    "score",
    "audit",
    "email",
    "memoryNotes",
    "candidateProfile",
    "meta",
    "why",
    "reason",
    "decision",
    "quality",
    "brainState",
    "conversation",
    "notes",
  ];

  it("contain no admin fields across a whole interview", async () => {
    const h = makeDeps();
    const seen = new Set<string>();
    const { intro, first, interviewId } = await startCore(h.deps);
    allKeys(intro, seen);
    allKeys(first, seen);
    for (let k = 0; k < 12; k++) {
      const res = await submitAnswer(h.deps, "00000000-0000-4000-8000-00000000000a", interviewId, {
        idempotencyKey: newKey(),
        text: LONG_ANSWER,
        signals: { answerMs: 1000, focusLostCount: 2, focusLostMs: 500, focusEvents: [], pasteCount: 1, pastedChars: 30, typedChars: 10 },
      });
      allKeys(res, seen);
      if (res.done) break;
    }
    expect([...seen].every((k) => (CANDIDATE_RESPONSE_FIELDS as readonly string[]).includes(k))).toBe(true);
    for (const f of ADMIN_FIELDS) expect(seen.has(f)).toBe(false);
  });
});
