// Integrity signals: admin-only, advisory, never returned to the candidate, never able to change a score.
// Fake data only.
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  INTEGRITY_SIGNAL_TYPES,
  MAX_FOCUS_EVENTS,
  RawSignalsSchema,
  THRESHOLDS,
  deriveIntegrity,
  type RawSignals,
} from "@/lib/integrity";
import { AnswerBodySchema } from "@/server/interview/public";
import { getCurrentInterview, submitAnswer } from "@/server/interview/service";
import { LONG_ANSWER, USER_A, allKeys, makeDeps, newKey, startCore } from "./helpers";

const SEC = 1000;
const MIN = 60 * SEC;
const quiet: RawSignals = { answerMs: 60 * SEC, focusLostCount: 0, focusLostMs: 0, focusEvents: [], pasteCount: 0, pastedChars: 0, typedChars: 200 };
const derive = (s: Partial<RawSignals> | null, answerChars = 200, serverAnswerMs: number | null = 60 * SEC) =>
  deriveIntegrity({ signals: s ? { ...quiet, ...s } : null, answerChars, serverAnswerMs });
const ofType = (list: ReturnType<typeof deriveIntegrity>, type: string) => list.find((x) => x.type === type);

describe("deriveIntegrity (src/lib/integrity.ts)", () => {
  it("knows exactly four signal types", () => {
    expect(INTEGRITY_SIGNAL_TYPES).toEqual(["focus_lost", "paste", "instant_long_answer", "long_gap"]);
  });

  it("a normal typed answer produces no signals; no client data and a short wait produces none either", () => {
    expect(derive({})).toEqual([]);
    expect(derive(null)).toEqual([]);
  });

  it("focus_lost: count and total time set the severity", () => {
    expect(ofType(derive({ focusLostCount: 1, focusLostMs: 5 * SEC }), "focus_lost")?.severity).toBe("low");
    expect(ofType(derive({ focusLostCount: 3, focusLostMs: 5 * SEC }), "focus_lost")?.severity).toBe("medium");
    expect(ofType(derive({ focusLostCount: 1, focusLostMs: 40 * SEC }), "focus_lost")?.severity).toBe("medium");
    expect(ofType(derive({ focusLostCount: 6, focusLostMs: 5 * SEC }), "focus_lost")?.severity).toBe("high");
    expect(ofType(derive({ focusLostCount: 2, focusLostMs: 3 * MIN }, 200, 10 * MIN), "focus_lost")?.severity).toBe("high");
    expect(ofType(derive({ focusLostCount: 2, focusLostMs: 30 * SEC }), "focus_lost")?.description).toMatch(/2 times \(about 30 s/);
  });

  it("paste: count and chars, share of the answer sets the severity", () => {
    expect(ofType(derive({ pasteCount: 1, pastedChars: 10 }), "paste")?.severity).toBe("low");
    expect(ofType(derive({ pasteCount: 1, pastedChars: 80 }, 400), "paste")?.severity).toBe("medium");
    expect(ofType(derive({ pasteCount: 2, pastedChars: 300 }, 400), "paste")?.severity).toBe("high");
    expect(ofType(derive({ pasteCount: 2, pastedChars: 300 }, 400), "paste")?.description).toMatch(/2 times \(about 300 characters, 75% of the answer\)/);
  });

  it("instant_long_answer: long non-pasted text arriving implausibly fast", () => {
    // 600 chars in 30 s = 1200 chars/min -> high
    expect(ofType(derive({ answerMs: 30 * SEC, typedChars: 5 }, 600, 30 * SEC), "instant_long_answer")?.severity).toBe("high");
    // 600 chars in 60 s = 600 chars/min -> medium
    expect(ofType(derive({ answerMs: 60 * SEC, typedChars: 600 }, 600, 60 * SEC), "instant_long_answer")?.severity).toBe("medium");
    // Normal typing speed -> nothing
    expect(ofType(derive({ answerMs: 3 * MIN, typedChars: 600 }, 600, 3 * MIN), "instant_long_answer")).toBeUndefined();
    // Short answers are never flagged, and pasted text is reported as paste instead.
    expect(ofType(derive({ answerMs: 2 * SEC }, 100, 2 * SEC), "instant_long_answer")).toBeUndefined();
    expect(ofType(derive({ answerMs: 5 * SEC, pasteCount: 1, pastedChars: 590 }, 600, 5 * SEC), "instant_long_answer")).toBeUndefined();
  });

  it("a client that lies about time is capped by the server-measured time", () => {
    // The client claims 10 minutes; the server saw the answer 20 s after the question.
    const out = derive({ answerMs: 10 * MIN, typedChars: 600 }, 600, 20 * SEC);
    expect(ofType(out, "instant_long_answer")?.severity).toBe("high");
    expect(ofType(out, "long_gap")).toBeUndefined();
  });

  it("long_gap: uses the server-measured wait", () => {
    expect(ofType(derive({}, 200, 4 * MIN), "long_gap")).toBeUndefined();
    expect(ofType(derive({}, 200, 6 * MIN), "long_gap")?.severity).toBe("low");
    expect(ofType(derive({}, 200, 9 * MIN), "long_gap")?.severity).toBe("medium");
    expect(ofType(derive({}, 200, THRESHOLDS.longGapHighMs), "long_gap")?.severity).toBe("high");
    expect(ofType(derive(null, 200, 13 * MIN), "long_gap")?.description).toMatch(/About 13 minutes/);
  });

  it("descriptions are neutral and advisory", () => {
    const all = derive({ answerMs: 5 * SEC, focusLostCount: 9, focusLostMs: 5 * MIN, pasteCount: 4, pastedChars: 900 }, 1500, 13 * MIN);
    expect(all.map((x) => x.type).sort()).toEqual(["focus_lost", "instant_long_answer", "long_gap", "paste"]);
    for (const s of all) {
      expect(["low", "medium", "high"]).toContain(s.severity);
      expect(s.description).not.toMatch(/cheat|suspicious|dishonest|lied|fraud|caught|guilty/i);
      expect(Object.keys(s).sort()).toEqual(["description", "severity", "type"]);
    }
  });
});

describe("validation and size limits", () => {
  it("accepts a normal payload and an answer without signals", () => {
    expect(RawSignalsSchema.safeParse(quiet).success).toBe(true);
    expect(AnswerBodySchema.safeParse({ idempotencyKey: "abcdefgh-1", text: "hi" }).success).toBe(true);
  });

  it.each([
    ["unknown key", { ...quiet, cameraOn: true }],
    ["negative time", { ...quiet, answerMs: -1 }],
    ["more than 6 hours", { ...quiet, answerMs: 7 * 60 * MIN }],
    ["fractional count", { ...quiet, pasteCount: 1.5 }],
    ["too many focus events", { ...quiet, focusEvents: Array(MAX_FOCUS_EVENTS + 1).fill({ kind: "blur", at: 1, ms: 1 }) }],
    ["bad focus kind", { ...quiet, focusEvents: [{ kind: "camera", at: 1, ms: 1 }] }],
    ["huge chars", { ...quiet, pastedChars: 2_000_000 }],
  ])("rejects %s", (_name, value) => {
    expect(RawSignalsSchema.safeParse(value).success).toBe(false);
    expect(AnswerBodySchema.safeParse({ idempotencyKey: "abcdefgh-1", text: "hi", signals: value }).success).toBe(false);
  });
});

describe("storage: admin-only, separate from the turn the flow reads", () => {
  it("raw and derived signals are stored with the candidate turn; listTurns never carries them", async () => {
    const h = makeDeps();
    const { interviewId } = await startCore(h.deps);
    const signals: RawSignals = { ...quiet, pasteCount: 2, pastedChars: 300, focusLostCount: 1, focusLostMs: 4000, focusEvents: [{ kind: "hidden", at: 1000, ms: 4000 }] };
    await submitAnswer(h.deps, USER_A, interviewId, { idempotencyKey: newKey(), text: LONG_ANSWER, signals });
    const stored = await h.repo.listTurnSignals(interviewId);
    const last = stored.at(-1)!;
    expect(last.signals).toEqual({ ...signals, inputMode: "text" }); // the input mode is set by the server
    expect(last.integrity.map((s) => s.type).sort()).toEqual(["focus_lost", "paste"]);
    for (const t of await h.repo.listTurns(interviewId)) {
      expect(Object.keys(t)).not.toContain("signals");
      expect(Object.keys(t)).not.toContain("integrity");
    }
  });

  it("long_gap is measured by the server even when the client sends nothing", async () => {
    const h = makeDeps();
    h.deps.timing = { questionSoftLimitMs: 60 * MIN, inactivityLimitMs: 60 * MIN };
    const { interviewId } = await startCore(h.deps);
    h.advance(9 * MIN);
    await submitAnswer(h.deps, USER_A, interviewId, { idempotencyKey: newKey(), text: LONG_ANSWER });
    const last = (await h.repo.listTurnSignals(interviewId)).at(-1)!;
    expect(last.signals).toBeNull();
    expect(last.integrity).toEqual([expect.objectContaining({ type: "long_gap", severity: "medium" })]);
  });

  it("are never returned to the candidate", async () => {
    const h = makeDeps();
    const { interviewId } = await startCore(h.deps);
    const signals: RawSignals = { ...quiet, answerMs: 2000, focusLostCount: 7, focusLostMs: 300_000, pasteCount: 5, pastedChars: 900, typedChars: 0 };
    const r = await submitAnswer(h.deps, USER_A, interviewId, { idempotencyKey: newKey(), text: LONG_ANSWER, signals });
    const current = await getCurrentInterview(h.deps, USER_A);
    expect((await h.repo.listTurnSignals(interviewId)).at(-1)!.integrity.length).toBeGreaterThan(0);
    for (const res of [r, current]) {
      const text = JSON.stringify(res);
      expect(text).not.toMatch(/signals?|integrity|severity|focus|paste|typed|instant_long_answer|long_gap|answerMs/i);
      expect([...allKeys(res)].every((k) => ["interview", "interviewId", "status", "message", "progress", "current", "total", "done"].includes(k))).toBe(true);
    }
  });
});

describe("integrity signals can never change scores", () => {
  async function runOnce(signals: RawSignals | undefined) {
    const h = makeDeps();
    h.deps.newId = () => "44444444-4444-4444-8444-444444444444";
    const { interviewId } = await startCore(h.deps);
    const qid = (await h.repo.getInterview(interviewId))!.questionIds[0];
    await submitAnswer(h.deps, USER_A, interviewId, { idempotencyKey: "same-key-0001", text: LONG_ANSWER, signals });
    const scorerCalls = h.llm.calls.filter((c) => c.kind === "scorer").map((c) => c.req.messages);
    const report = h.repo.reports.get(`${interviewId}|${qid}`)!;
    return { scorerCalls, report: { ...report, updatedAt: null } };
  }

  it("the same answer with heavy signals and with none gives identical scorer input and an identical report", async () => {
    const heavy: RawSignals = { answerMs: 1000, focusLostCount: 50, focusLostMs: 3 * 60 * MIN, focusEvents: [], pasteCount: 20, pastedChars: 5000, typedChars: 0 };
    const a = await runOnce(heavy);
    const b = await runOnce(undefined);
    expect(a.scorerCalls).toHaveLength(1);
    expect(a.scorerCalls).toEqual(b.scorerCalls);
    expect(a.report).toEqual(b.report);
    expect(JSON.stringify(a.scorerCalls)).not.toMatch(/paste|focus|integrity|signal/i);
  });

  it("structurally: nothing in the scoring module (src/ai-screening) imports the integrity code", () => {
    const root = path.join(process.cwd(), "src/ai-screening");
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = path.join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (p.endsWith(".ts")) files.push(p);
      }
    };
    walk(root);
    expect(files.length).toBeGreaterThan(10);
    for (const f of files) expect(readFileSync(f, "utf8"), f).not.toMatch(/integrity/i);
  });

  it("structurally: the score functions take only a question and a { role, text, at } transcript", () => {
    const svc = readFileSync(path.join(process.cwd(), "src/server/interview/service.ts"), "utf8");
    const scoreFn = svc.slice(svc.indexOf("export async function scoreAndStore"), svc.indexOf("export async function retryPendingReports"));
    expect(scoreFn).not.toMatch(/signals|integrity/i);
    const scoringTranscript = svc.slice(svc.indexOf("export function scoringTranscript"), svc.indexOf("/** The question or follow-up"));
    expect(scoringTranscript).toMatch(/role: t\.role,\s*text:[^,]+,\s*at: /);
  });
});
