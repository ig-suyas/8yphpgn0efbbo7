// Logs never carry answers, transcripts, emails or tokens: not what we write, and not what the
// framework would print for an error nobody caught. Fake data only.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LlmError } from "@/ai-screening/llm/LlmClient";
import { MemoryAdminRepo } from "@/server/admin/memory-repo";
import { authConfig } from "@/server/auth/config";
import { HttpError } from "@/server/http";
import { MemoryInterviewRepo } from "@/server/interview/memory-repo";
import { NDJSON } from "@/server/interview/public";
import { describeError, guardConsole, logEvent, redact } from "@/server/log";
import { withRequestId } from "@/server/request-context";
import { FakeLlm, INTRO_ANSWER, LONG_ANSWER } from "./helpers";

const state = vi.hoisted(() => ({
  user: null as null | { id: string; email: string; emailVerified: boolean; consented: boolean; name?: string },
  repo: null as unknown,
  admin: null as unknown,
  llm: null as unknown,
  stt: null as unknown,
  after: [] as (() => unknown)[],
}));
vi.mock("next/server", () => ({ after: (fn: () => unknown) => void state.after.push(fn) }));
vi.mock("next/navigation", () => ({ unstable_rethrow: () => {}, notFound: () => {} }));
vi.mock("@/server/auth/session", () => ({
  requireUser: async () => {
    if (!state.user) throw new HttpError(401, "unauthenticated", "Please sign in.");
    return state.user;
  },
}));
vi.mock("@/server/auth", () => ({ auth: async () => ({ user: state.user }) }));
vi.mock("@/server/db/repo", () => ({
  DrizzleInterviewRepo: class {
    constructor() {
      return state.repo as never;
    }
  },
}));
vi.mock("@/server/admin/deps", () => ({
  productionAdminDeps: () => ({ admin: state.admin, interview: { repo: state.repo, llm: () => ({ client: state.llm, chatModel: "c", scoreModel: "s" }) } }),
}));
vi.mock("@/server/llm", () => ({ getLlm: () => ({ client: state.llm, chatModel: "c", scoreModel: "s" }) }));
vi.mock("@/server/voice/stt-env", () => ({ getStt: () => state.stt }));

const { POST: startPOST } = await import("@/app/api/interviews/route");
const { POST: textPOST } = await import("@/app/api/interviews/[id]/answer/route");
const { POST: audioPOST } = await import("@/app/api/interviews/[id]/answer-audio/route");
const { DELETE: deletePOST } = await import("@/app/api/admin/candidates/[userId]/route");
const { GET: exportGET } = await import("@/app/api/admin/candidates/[userId]/export/route");

const EMAIL = "canary.person@example.test";
const ANSWER = "ANSWER-CANARY I kept a queue per tenant.";
const SPOKEN = "SPOKEN-CANARY we shard by customer.";
const TOKEN = "gsk_CANARYtoken0000000000000000";
const SESSION = "eyJhbGciOiJkaXIiLCJlbmMiOiJBMjU2Q0JDIn0..CANARYpayload0000.CANARYsignature000";
const SECRETS = /canary/i;

/** Capture everything any console method receives, as the terminal would print it. */
function capture() {
  const lines: string[] = [];
  const spies = (["log", "info", "warn", "error", "debug", "trace"] as const).map((m) =>
    vi.spyOn(console, m).mockImplementation((...args: unknown[]) => void lines.push(args.map((a) => (a instanceof Error ? `${a.stack} ${JSON.stringify(a)}` : typeof a === "object" ? JSON.stringify(a) : String(a))).join(" "))),
  );
  return { lines, text: () => lines.join("\n"), restore: () => spies.forEach((s) => s.mockRestore()) };
}

/** What Drizzle throws: the SQL and every parameter in the message. */
class DrizzleQueryError extends Error {
  query = "insert into turns (text) values ($1)";
  params: unknown[];
  constructor(params: unknown[], cause = Object.assign(new Error("connection reset"), { code: "ECONNRESET" })) {
    super(`Failed query: insert into turns (text) values ($1)\nparams: ${params.join(",")}`, { cause });
    this.params = params;
  }
}

afterEach(() => vi.restoreAllMocks());

describe("redaction", () => {
  it("removes emails, tokens, database URLs and query parameters", () => {
    const dirty = `user ${EMAIL} (canary%40example.test) key ${TOKEN} Bearer abcdefgh.CANARY cookie authjs.session-token=CANARY123; ${SESSION} postgres://u:CANARY@host:6543/db\nFailed query\nparams: ${ANSWER}`;
    const clean = redact(dirty);
    expect(clean).not.toMatch(SECRETS);
    expect(clean).not.toContain("example.test");
    expect(redact("interview abandoned after inactivity (3 of 8)")).toBe("interview abandoned after inactivity (3 of 8)");
  });

  it("describes errors by kind only", () => {
    expect(describeError(new LlmError("http", `provider said ${ANSWER}`, { status: 400 }))).toBe("LlmError:http:400");
    expect(describeError(new DrizzleQueryError([EMAIL]))).toBe("Error:ECONNRESET");
    expect(describeError(`${ANSWER}`)).toBe("string");
  });

  it("guards the console against errors nobody caught", () => {
    const written: string[] = [];
    const fake = Object.fromEntries(["log", "info", "warn", "error", "debug", "trace"].map((m) => [m, (...a: unknown[]) => void written.push(a.join(" "))])) as unknown as Console;
    guardConsole(fake);
    guardConsole(fake);
    fake.error(" ⨯", Object.assign(new DrizzleQueryError([EMAIL, ANSWER]), { digest: "123456" }));
    fake.error(new LlmError("http", `failed_generation: ${ANSWER}`));
    fake.error(new SyntaxError(`Unexpected token in "${ANSWER}"`));
    fake.warn(new Error(`no row for ${EMAIL}`));
    fake.log("notice", { email: EMAIL, token: TOKEN });
    fake.info(`signed in ${EMAIL}`);
    const out = written.join("\n");
    expect(written).toHaveLength(6);
    expect(out).not.toMatch(SECRETS);
    // Still useful: the kind of error, its code, digest, stack frames and safe messages.
    expect(out).toContain("Error:ECONNRESET (digest 123456)");
    expect(out).toContain("LlmError:http");
    expect(out).toContain("Error: no row for [email]");
    expect(out).toMatch(/\n\s+at /);
  });

  it("writes one JSON line per event, with the request id", () => {
    const log = capture();
    withRequestId(new Request("http://localhost/x", { headers: { "x-request-id": "trace-log-0001" } }), () => logEvent("warn", "interview", "scoring attempt failed", { error: "LlmError:timeout", count: 2 }));
    log.restore();
    expect(JSON.parse(log.lines[0])).toEqual({ level: "warn", where: "interview", message: "scoring attempt failed", requestId: "trace-log-0001", error: "LlmError:timeout", count: 2 });
  });

  it("keeps Auth.js errors to their kind", () => {
    const log = capture();
    authConfig.logger.error(new DrizzleQueryError([EMAIL, SESSION]));
    authConfig.logger.debug();
    log.restore();
    expect(log.lines).toHaveLength(1);
    expect(log.text()).not.toMatch(SECRETS);
  });
});

describe("server code", () => {
  it("writes to the console only through the logger", () => {
    const offenders: string[] = [];
    for (const file of readdirSync("src", { recursive: true, encoding: "utf8" })) {
      const path = join("src", file).replace(/\\/g, "/");
      if (!/\.tsx?$/.test(path) || /\/(tests|sim)\//.test(path) || path === "src/server/log.ts") continue;
      if (/\bconsole\s*\.\s*\w+\s*\(|process\.std(out|err)\.write/.test(readFileSync(path, "utf8"))) offenders.push(path);
    }
    expect(offenders).toEqual([]);
  });

  it("logs nothing personal while a candidate is interviewed, things fail, and an admin exports and deletes", async () => {
    vi.stubEnv("ADMIN_EMAILS", "admin@example.test");
    const llm = new FakeLlm()
      .queue("profile", new LlmError("http", `failed_generation: ${ANSWER}`))
      .queue("plan", `not json ${ANSWER}`, `not json ${ANSWER}`)
      .queue("brain", new LlmError("http", `upstream echoed ${ANSWER} ${TOKEN}`, { status: 500 }), `{"broken": "${ANSWER}"`)
      .queue("interviewer", new Error(`could not answer ${EMAIL}`))
      .queue("scorer", `nonsense ${ANSWER}`, new DrizzleQueryError([ANSWER]), new LlmError("timeout", ANSWER))
      .queue("memory", new SyntaxError(ANSWER));
    const repo = new MemoryInterviewRepo();
    const admin = new MemoryAdminRepo(repo);
    const user = { id: "00000000-0000-4000-8000-0000000000f1", email: EMAIL, emailVerified: true, consented: true, name: "Canary Person" };
    admin.addUser({ id: user.id, email: EMAIL, name: user.name });
    let sttFails = false;
    const stt = {
      transcribe: async () => {
        if (sttFails) throw new Error(`stt broke on ${SPOKEN}`);
        return { text: SPOKEN, duration: 5, segments: [{ text: SPOKEN, no_speech_prob: 0.01, avg_logprob: -0.2, compression_ratio: 1.2 }] };
      },
    };
    Object.assign(state, { repo, admin, llm, stt, user });
    const log = capture();
    const headers = { "Content-Type": "application/json", host: "localhost", origin: "http://localhost", cookie: `authjs.session-token=${SESSION}` };
    const flush = async () => {
      while (state.after.length) await state.after.shift()!();
    };
    const post = (url: string, body: unknown, accept?: string) => new Request(`http://localhost${url}`, { method: "POST", headers: { ...headers, ...(accept ? { Accept: accept } : {}) }, body: JSON.stringify(body) });

    const started = await (await startPOST(post("/api/interviews", { trackId: "backend", level: "junior" }))).json();
    const id = started.interviewId as string;
    const ctx = { params: Promise.resolve({ id }) } as never;
    const answer = async (text: string, accept?: string) => {
      await (await textPOST(post(`/api/interviews/${id}/answer`, { idempotencyKey: `log-${crypto.randomUUID()}`, text }, accept), ctx)).text();
      await flush();
    };
    await answer(`${INTRO_ANSWER} ${ANSWER}`);
    for (let i = 0; i < 4; i++) await answer(`${LONG_ANSWER} ${ANSWER}`, i % 2 ? NDJSON : undefined);

    const audio = () => {
      const form = new FormData();
      const bytes = new Uint8Array(2048);
      bytes.set([0x1a, 0x45, 0xdf, 0xa3]);
      form.append("audio", new Blob([bytes], { type: "audio/webm" }), "a");
      for (const [k, v] of Object.entries({ idempotencyKey: `log-voice-${crypto.randomUUID()}`, inputMode: "voice", durationMs: "6000", peakLevel: "0.4" })) form.append(k, v);
      return new Request(`http://localhost/api/interviews/${id}/answer-audio`, { method: "POST", headers: { host: "localhost", origin: "http://localhost" }, body: form });
    };
    await (await audioPOST(audio(), ctx)).text();
    sttFails = true;
    await (await audioPOST(audio(), ctx)).text();
    await flush();

    // The database fails mid-request, parameters and all.
    const broken = new Proxy(repo, { get: (t, k) => (k === "findTurnByKey" ? () => Promise.reject(new DrizzleQueryError([EMAIL, ANSWER])) : Reflect.get(t, k).bind?.(t) ?? Reflect.get(t, k)) });
    state.repo = broken;
    await answer(ANSWER);
    await answer(ANSWER, NDJSON);
    state.repo = repo;

    state.user = { id: "u-admin", email: "admin@example.test", emailVerified: true, consented: true };
    const uctx = { params: Promise.resolve({ userId: user.id }) } as never;
    const base = `http://localhost/api/admin/candidates/${user.id}`;
    const exported = await exportGET(new Request(`${base}/export`, { headers }), uctx);
    expect(exported.status).toBe(200);
    expect(exported.headers.get("content-disposition")).toContain("attachment");
    expect(await exported.text()).toContain("ANSWER-CANARY");
    const wrong = await deletePOST(new Request(base, { method: "DELETE", headers, body: JSON.stringify({ confirmEmail: "someone@example.test" }) }), uctx);
    expect(wrong.status).toBe(422);
    const gone = await deletePOST(new Request(base, { method: "DELETE", headers, body: JSON.stringify({ confirmEmail: EMAIL }) }), uctx);
    expect(gone.status).toBe(200);
    log.restore();

    // The scan means something only if the failures really were logged.
    expect(log.lines.length).toBeGreaterThanOrEqual(5);
    expect(log.text()).toMatch(/request failed|unexpected error/);
    expect(log.text()).toContain("ECONNRESET");
    expect(log.text()).not.toMatch(SECRETS);
    expect(log.text()).not.toMatch(/@example\.test|authjs\.session-token=eyJ/);
    expect(admin.users.has(user.id)).toBe(false);
    expect(JSON.stringify(admin.audit)).not.toMatch(SECRETS);
  });
});
