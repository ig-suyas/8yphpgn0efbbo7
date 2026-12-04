// Data lifecycle: one candidate's data can be exported and deleted completely (both audited), audio is
// never kept anywhere, and the browser never gets a transcript back. In-memory repos, fake data only.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { is } from "drizzle-orm";
import { PgTable, getTableConfig } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { MemoryAdminRepo } from "@/server/admin/memory-repo";
import { deleteCandidateData, exportCandidateData, getCandidateDetail, type AdminDeps } from "@/server/admin/service";
import * as schema from "@/server/db/schema";
import { startInterview, submitAnswer } from "@/server/interview/service";
import { submitAudioAnswer, type VoiceDeps } from "@/server/voice/answer-audio";
import { INTRO_ANSWER, LONG_ANSWER, USER_A, USER_B, makeDeps, newKey, startCore } from "./helpers";

const ADMIN = { email: "admin@example.test" };
const EMAIL_A = "ada.export@example.test";
const EMAIL_B = "bo.other@example.test";

async function harness() {
  const h = makeDeps();
  const admin = new MemoryAdminRepo(h.repo);
  const deps: AdminDeps = { admin, interview: h.deps, now: h.deps.now };
  admin.addUser({ id: USER_A, email: EMAIL_A, name: "Ada Export" });
  admin.addUser({ id: USER_B, email: EMAIL_B, name: "Bo Other" });

  const a = await startCore(h.deps, USER_A);
  await submitAnswer(h.deps, USER_A, a.interviewId, {
    idempotencyKey: newKey(),
    text: `ADA-ANSWER ${LONG_ANSWER}`,
    signals: { answerMs: 20_000, focusLostCount: 1, focusLostMs: 4000, focusEvents: [], pasteCount: 2, pastedChars: 400, typedChars: 10 },
  });
  const b = await startCore(h.deps, USER_B);
  await submitAnswer(h.deps, USER_B, b.interviewId, { idempotencyKey: newKey(), text: `BO-ANSWER ${LONG_ANSWER}` });
  // An earlier, abandoned interview of the first candidate, with an unfinished spoken answer.
  await h.repo.setStatus(a.interviewId, ["in_progress"], "abandoned", h.deps.now!());
  const again = await startInterview(h.deps, USER_A, { trackId: "frontend", level: "junior" });
  await submitAnswer(h.deps, USER_A, again.interviewId, { idempotencyKey: newKey(), text: INTRO_ANSWER });
  await h.repo.putAnswerPart(again.interviewId, "unfinished-answer-1", 0, "ADA-UNFINISHED words", h.deps.now!());
  admin.overrides.push({ id: "o-ada", interviewId: a.interviewId, questionId: "q", criterion: "c", originalScore: 1, newScore: 2, reason: "ADA-OVERRIDE", byEmail: ADMIN.email, createdAt: h.deps.now!() });
  return { ...h, admin, deps, ids: [a.interviewId, again.interviewId], other: b.interviewId };
}

const dump = (v: unknown) => JSON.stringify(v, (_k, x) => (x instanceof Map ? [...x.entries()] : x instanceof Set ? [...x] : x));

describe("export one candidate's data", () => {
  it("holds everything stored about them and nothing about anyone else, and is audited", async () => {
    const h = await harness();
    const out = await exportCandidateData(h.deps, ADMIN, USER_A);
    const text = JSON.stringify(out);

    expect(out.candidate).toMatchObject({ id: USER_A, email: EMAIL_A, name: "Ada Export" });
    expect(out.interviews.map((i) => i.id).sort()).toEqual([...h.ids].sort());
    for (const piece of ["ADA-ANSWER", "ADA-UNFINISHED", "ADA-OVERRIDE", "candidateProfile", "generatedQuestions", "pastedChars", "memoryNotes"]) expect(text, piece).toContain(piece);
    const first = out.interviews.find((i) => i.id === h.ids[0])!;
    expect(first.turns.length).toBeGreaterThanOrEqual(4);
    expect(first.turns.some((t) => t.integrity?.length)).toBe(true);
    expect(first.reports.length).toBeGreaterThanOrEqual(1);
    for (const other of ["BO-ANSWER", EMAIL_B, USER_B, h.other]) expect(text, other).not.toContain(other);

    expect(h.admin.audit).toEqual([expect.objectContaining({ actorEmail: ADMIN.email, action: "export_candidate", target: USER_A, detail: { interviews: 2 }, createdAt: expect.any(Date) })]);
    expect(dump(h.admin.audit)).not.toMatch(/ada|ADA-/i);
  });

  it("is a 404 for an unknown person and writes nothing", async () => {
    const h = await harness();
    await expect(exportCandidateData(h.deps, ADMIN, "99999999-9999-4999-8999-999999999999")).rejects.toMatchObject({ status: 404 });
    expect(h.admin.audit).toHaveLength(0);
  });
});

describe("delete one candidate's data", () => {
  it("needs their email, and changes nothing otherwise", async () => {
    const h = await harness();
    const before = dump([h.repo, h.admin.users, h.admin.overrides]);
    await expect(deleteCandidateData(h.deps, ADMIN, USER_A, EMAIL_B)).rejects.toMatchObject({ status: 422, code: "confirm_mismatch" });
    expect(dump([h.repo, h.admin.users, h.admin.overrides])).toBe(before);
    expect(h.admin.audit).toHaveLength(0);
  });

  it("removes every interview, answer, signal, score, profile and the account, and only theirs", async () => {
    const h = await harness();
    const turnIds = h.repo.turns.filter((t) => h.ids.includes(t.interviewId)).map((t) => t.id);
    expect(turnIds.some((id) => h.repo.signals.has(id))).toBe(true);

    expect(await deleteCandidateData(h.deps, ADMIN, USER_A, ` ${EMAIL_A.toUpperCase()} `)).toEqual({ interviews: 2 });

    const left = dump([h.repo, h.admin.users, h.admin.overrides]);
    for (const gone of [USER_A, EMAIL_A, "ADA-", ...h.ids, ...turnIds]) expect(left, gone).not.toContain(gone);
    expect(await getCandidateDetail(h.deps, h.ids[0])).toBeNull();
    expect(h.admin.users.has(USER_B)).toBe(true);
    expect(left).toContain("BO-ANSWER");
    expect(await getCandidateDetail(h.deps, h.other)).not.toBeNull();

    // Only ids stay behind.
    expect(h.admin.audit).toEqual([expect.objectContaining({ action: "delete_candidate_data", target: USER_A, detail: { interviews: 2, sample: false } })]);
    expect(dump(h.admin.audit)).not.toContain(EMAIL_A);
    await expect(exportCandidateData(h.deps, ADMIN, USER_A)).rejects.toMatchObject({ status: 404 });
    await expect(deleteCandidateData(h.deps, ADMIN, USER_A, EMAIL_A)).rejects.toMatchObject({ status: 404 });
  });
});

describe("audio", () => {
  const MARK = "AUDIOBYTES-CANARY";
  const clip = () => {
    const bytes = new Uint8Array(2048);
    bytes.set([0x1a, 0x45, 0xdf, 0xa3]);
    bytes.set(new TextEncoder().encode(MARK), 64);
    return new Blob([bytes], { type: "audio/webm" });
  };

  it("is dropped after transcription: nothing stored holds it, and no transcript comes back", async () => {
    const h = makeDeps();
    const words = "SPOKEN-WORDS I would add an index and measure the query plan before and after the change.";
    const deps: VoiceDeps = { ...h.deps, stt: () => ({ transcribe: async () => ({ text: words, duration: 5, segments: [{ text: words, no_speech_prob: 0.01, avg_logprob: -0.2, compression_ratio: 1.2 }] }) }) };
    const { interviewId } = await startCore(deps, USER_A);
    const base = { inputMode: "voice" as const, audio: clip(), audioType: "audio/webm" as const, durationMs: 5000, peakLevel: 0.5 };
    const chunk = await submitAudioAnswer(deps, USER_A, interviewId, { ...base, idempotencyKey: "audio-chunked-001", part: 0 });
    const final = await submitAudioAnswer(deps, USER_A, interviewId, { ...base, idempotencyKey: "audio-chunked-001", part: 1, final: "1", parts: 2 });
    const single = await submitAudioAnswer(deps, USER_A, interviewId, { ...base, idempotencyKey: "audio-single-0001" });

    for (const result of [chunk, final, single]) expect(JSON.stringify(result)).not.toContain("SPOKEN-WORDS");
    const stored = dump(h.repo);
    expect(stored).toContain("SPOKEN-WORDS");
    expect(stored).not.toContain(MARK);
    expect(stored).not.toContain(Buffer.from(MARK).toString("base64").slice(0, 16));
    expect(h.logs.join(" ")).not.toMatch(/SPOKEN-WORDS|AUDIOBYTES/);
  });

  it("has nowhere to go: no binary column in the database, no file or object storage in server code", () => {
    const tables = Object.values(schema).filter((v) => is(v, PgTable)) as PgTable[];
    expect(tables.length).toBeGreaterThanOrEqual(10);
    for (const table of tables) {
      const { name, columns } = getTableConfig(table);
      for (const c of columns) {
        expect(c.getSQLType(), `${name}.${c.name}`).not.toMatch(/bytea|blob|oid/i);
        expect(c.name, `${name}.${c.name}`).not.toMatch(/audio|recording|blob/i);
      }
    }
    for (const root of ["src/server", "src/app/api"]) {
      for (const file of readdirSync(root, { recursive: true, encoding: "utf8" })) {
        const path = join(root, file).replace(/\\/g, "/");
        if (!path.endsWith(".ts") || /\/(tests|sim)\//.test(path)) continue;
        expect(readFileSync(path, "utf8"), path).not.toMatch(/from ["'](node:)?fs|writeFile|createWriteStream|supabase-js|@vercel\/blob|client-s3/);
      }
    }
  });
});
