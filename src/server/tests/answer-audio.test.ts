// Voice answers: POST /api/interviews/:id/answer-audio through the real route handler (auth, repo,
// LLM and speech-to-text replaced by fakes), the Groq speech-to-text client, the hallucination guard,
// the scorer prompt line and the voice integrity rules. Fake data only.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PROMPTS, SCORER_PROMPT } from "@/ai-screening";
import { buildScorerMessages } from "@/ai-screening/prompts/scorer";
import { HIDDEN_STRINGS } from "@/components/candidate/fixtures";
import { deriveIntegrity, type RawSignals } from "@/lib/integrity";
import { VOICE_CONFIG } from "@/lib/voice/config";
import { HttpError } from "@/server/http";
import { DIDNT_CATCH } from "@/server/interview/flow";
import { MemoryInterviewRepo } from "@/server/interview/memory-repo";
import { CANDIDATE_RESPONSE_FIELDS, NDJSON, STREAM_EVENT_FIELDS, type StreamEvent } from "@/server/interview/public";
import { readStreamEvents } from "@/server/interview/stream";
import { startInterview, submitAnswer, type ServiceDeps } from "@/server/interview/service";
import { SttError, cleanTranscript, createGroqStt, isKnownHallucination, whisperPrompt, type SttClient, type SttResult } from "@/server/voice/stt";
import { FakeLlm, INTRO_ANSWER, LONG_ANSWER, allKeys, brainReply } from "./helpers";

const state = vi.hoisted(() => ({
  user: null as null | { id: string; email: string; emailVerified: boolean; consented: boolean },
  repo: null as unknown,
  llm: null as unknown,
  stt: null as unknown,
  /** Work the routes defer with after(): run by flushAfter(). */
  after: [] as (() => unknown)[],
}));

vi.mock("next/server", () => ({ after: (fn: () => unknown) => void state.after.push(fn) }));
vi.mock("next/navigation", () => ({ unstable_rethrow: () => {} }));
vi.mock("@/server/auth/session", () => ({
  requireUser: async () => {
    if (!state.user) throw new HttpError(401, "unauthenticated", "Please sign in.");
    return state.user;
  },
}));
vi.mock("@/server/db/repo", () => ({
  DrizzleInterviewRepo: class {
    constructor() {
      return state.repo as never;
    }
  },
}));
vi.mock("@/server/llm", () => ({ getLlm: () => ({ client: state.llm, chatModel: "chat-model", scoreModel: "score-model" }) }));
vi.mock("@/server/voice/stt-env", () => ({ getStt: () => state.stt }));

const { POST: audioPOST } = await import("@/app/api/interviews/[id]/answer-audio/route");
const { POST: textPOST } = await import("@/app/api/interviews/[id]/answer/route");

const TRANSCRIPT = "I would put a cache in front of the orders service and invalidate it on every write event from the queue.";

let userN = 0;
const freshUser = () => {
  userN += 1;
  return { id: `00000000-0000-4000-8000-${String(900 + userN).padStart(12, "0")}`, email: `voice${userN}@example.test`, emailVerified: true, consented: true };
};

const webm = (bytes = 2048) => {
  const b = new Uint8Array(bytes);
  b.set([0x1a, 0x45, 0xdf, 0xa3]);
  return b;
};

const sttReply = (text: string, extra: Partial<SttResult> = {}): SttResult => ({
  text,
  duration: 6,
  segments: [{ text, no_speech_prob: 0.01, avg_logprob: -0.2, compression_ratio: 1.3 }],
  ...extra,
});

function fakeStt(reply: SttResult | Error | (() => SttResult) = sttReply(TRANSCRIPT)) {
  const calls: { filename: string; prompt?: string; size: number }[] = [];
  const client: SttClient = {
    transcribe: vi.fn(async (input) => {
      calls.push({ filename: input.filename, prompt: input.prompt, size: input.audio.size });
      if (reply instanceof Error) throw reply;
      return typeof reply === "function" ? reply() : reply;
    }),
  };
  return { client, calls };
}

const SIGNALS: RawSignals = { answerMs: 40_000, focusLostCount: 0, focusLostMs: 0, focusEvents: [], pasteCount: 3, pastedChars: 900, typedChars: 0 };

function audioRequest(
  id: string,
  o: { key?: string; audio?: Blob | null; signals?: unknown; extra?: Record<string, string>; inputMode?: string; durationMs?: number; peakLevel?: number } = {},
) {
  const form = new FormData();
  if (o.audio !== null) form.append("audio", o.audio ?? new Blob([webm()], { type: "audio/webm;codecs=opus" }), "answer");
  form.append("idempotencyKey", o.key ?? `voice-${crypto.randomUUID()}`);
  form.append("inputMode", o.inputMode ?? "voice");
  form.append("signals", JSON.stringify(o.signals ?? SIGNALS));
  form.append("durationMs", String(o.durationMs ?? 6000));
  form.append("peakLevel", String(o.peakLevel ?? 0.4));
  for (const [k, v] of Object.entries(o.extra ?? {})) form.append(k, v);
  return new Request(`http://localhost/api/interviews/${id}/answer-audio`, { method: "POST", headers: { host: "localhost", origin: "http://localhost" }, body: form });
}

const ctx = (id: string) => ({ params: Promise.resolve({ id }) }) as never;
const callAudio = async (id: string, o?: Parameters<typeof audioRequest>[1]) => {
  const res = await audioPOST(audioRequest(id, o), ctx(id));
  return { status: res.status, body: await res.json(), headers: res.headers };
};

let repo: MemoryInterviewRepo;
let llm: FakeLlm;
let deps: ServiceDeps;

beforeEach(() => {
  repo = new MemoryInterviewRepo();
  llm = new FakeLlm();
  state.repo = repo;
  state.llm = llm;
  state.stt = fakeStt().client;
  state.user = freshUser();
  state.after = [];
  deps = { repo, llm: () => ({ client: llm, chatModel: "chat-model", scoreModel: "score-model" }), log: () => {} };
});

/** An interview for the current user at its first core question. */
async function atCore(userId = state.user!.id) {
  const intro = await startInterview(deps, userId, { trackId: "backend", level: "junior" });
  await submitAnswer(deps, userId, intro.interviewId, { idempotencyKey: `intro-${crypto.randomUUID()}`, text: INTRO_ANSWER });
  return intro.interviewId;
}

const candidateTurns = async (id: string) => (await repo.listTurns(id)).filter((t) => t.role === "candidate");

describe("POST /api/interviews/:id/answer-audio", () => {
  it("transcribes, saves the transcript server-side, and returns only the interviewer's message and progress", async () => {
    const id = await atCore();
    const stt = fakeStt();
    state.stt = stt.client;
    const r = await callAudio(id);
    expect(r.status).toBe(200);
    expect(stt.calls).toHaveLength(1);
    expect(stt.calls[0].filename).toBe("answer.webm");
    const saved = (await candidateTurns(id)).at(-1)!;
    expect(saved.text).toBe(TRANSCRIPT);
    // Never returned: not the transcript, not a word of it.
    const raw = JSON.stringify(r.body);
    expect(raw).not.toContain(TRANSCRIPT);
    expect(raw).not.toContain("orders service");
    expect([...allKeys(r.body)].every((k) => (CANDIDATE_RESPONSE_FIELDS as readonly string[]).includes(k))).toBe(true);
  });

  it("returns exactly the same response shape as the text answer route", async () => {
    const id = await atCore();
    const voice = await callAudio(id);
    const id2 = await atCore((state.user = freshUser()).id);
    const textRes = await textPOST(
      new Request(`http://localhost/api/interviews/${id2}/answer`, {
        method: "POST",
        headers: { "content-type": "application/json", host: "localhost", origin: "http://localhost" },
        body: JSON.stringify({ idempotencyKey: `text-${crypto.randomUUID()}`, text: LONG_ANSWER }),
      }),
      ctx(id2),
    );
    const text = await textRes.json();
    expect(textRes.status).toBe(200);
    expect([...allKeys(voice.body)].sort()).toEqual([...allKeys(text)].sort());
    expect(Object.keys(voice.body).sort()).toEqual(["done", "interviewId", "message", "progress", "status"]);
  });

  it("needs a session", async () => {
    const id = await atCore();
    state.user = null;
    const r = await callAudio(id);
    expect(r.status).toBe(401);
    expect(r.headers.get("content-type")).toContain("application/problem+json");
  });

  it("someone else's interview looks missing, and is never transcribed", async () => {
    const id = await atCore();
    const stt = fakeStt();
    state.stt = stt.client;
    state.user = freshUser();
    const r = await callAudio(id);
    expect(r.status).toBe(404);
    expect(stt.calls).toHaveLength(0);
    expect(await candidateTurns(id)).toHaveLength(1); // only the intro answer
  });

  it("a finished or idle interview is refused without transcribing", async () => {
    const id = await atCore();
    const stt = fakeStt();
    state.stt = stt.client;
    await repo.setStatus(id, ["in_progress"], "completed", new Date());
    const r = await callAudio(id);
    expect(r.status).toBe(409);
    expect(stt.calls).toHaveLength(0);
  });

  it("rejects a non-multipart body, a non-audio type and a renamed non-audio file (415)", async () => {
    const id = await atCore();
    const json = await audioPOST(
      new Request(`http://localhost/api/interviews/${id}/answer-audio`, { method: "POST", headers: { "content-type": "application/json", host: "localhost", origin: "http://localhost" }, body: "{}" }),
      ctx(id),
    );
    expect(json.status).toBe(415);
    expect((await callAudio(id, { audio: new Blob([webm()], { type: "text/plain" }) })).status).toBe(415);
    expect((await callAudio(id, { audio: new Blob([webm()], { type: "video/webm" }) })).status).toBe(415);
    const renamed = await callAudio(id, { audio: new Blob(["just some text, not audio"], { type: "audio/webm" }) });
    expect(renamed.status).toBe(415);
    expect(renamed.body.code).toBe("unsupported_audio");
  });

  it("accepts the allowlisted containers (webm, ogg, mp4, wav)", async () => {
    const heads: [string, number[]][] = [
      ["audio/ogg;codecs=opus", [0x4f, 0x67, 0x67, 0x53]],
      ["audio/mp4", [0, 0, 0, 0x20, 0x66, 0x74, 0x79, 0x70]],
      ["audio/wav", [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x41, 0x56, 0x45]],
    ];
    for (const [type, head] of heads) {
      state.user = freshUser();
      const id = await atCore();
      const b = new Uint8Array(1024);
      b.set(head);
      expect((await callAudio(id, { audio: new Blob([b], { type }) })).status, type).toBe(200);
    }
  });

  it("rejects audio over 4 MB (413) without transcribing", async () => {
    const id = await atCore();
    const stt = fakeStt();
    state.stt = stt.client;
    const r = await callAudio(id, { audio: new Blob([webm(VOICE_CONFIG.maxUploadBytes + 1)], { type: "audio/webm" }) });
    expect(r.status).toBe(413);
    expect(stt.calls).toHaveLength(0);
  });

  it("validates the fields with zod (problem details 422)", async () => {
    const id = await atCore();
    expect((await callAudio(id, { key: "bad key!" })).status).toBe(422);
    expect((await callAudio(id, { inputMode: "text" })).status).toBe(422);
    expect((await callAudio(id, { signals: { answerMs: -1 } })).status).toBe(422);
    expect((await callAudio(id, { extra: { transcript: "smuggled" } })).status).toBe(422);
    expect((await callAudio(id, { audio: null })).status).toBe(422);
  });

  it("is rate limited per user", async () => {
    const id = await atCore();
    let last = 0;
    let retryAfter: string | null = null;
    for (let i = 0; i < 70; i++) {
      // Invalid bodies still count: the per-request limit (sized for answer chunks) is checked before any work.
      const res = await audioPOST(
        new Request(`http://localhost/api/interviews/${id}/answer-audio`, { method: "POST", headers: { "content-type": "application/json", host: "localhost", origin: "http://localhost" }, body: "{}" }),
        ctx(id),
      );
      last = res.status;
      retryAfter = res.headers.get("retry-after");
      if (last === 429) break;
    }
    expect(last).toBe(429);
    expect(Number(retryAfter)).toBeGreaterThan(0);
  });

  it("is idempotent: a repeated key returns the same reply, never transcribes twice and never adds a turn", async () => {
    const id = await atCore();
    const stt = fakeStt();
    state.stt = stt.client;
    const key = `voice-${crypto.randomUUID()}`;
    const a = await callAudio(id, { key });
    const b = await callAudio(id, { key });
    expect(b.status).toBe(200);
    expect(b.body).toEqual(a.body);
    expect(stt.calls).toHaveLength(1);
    expect((await candidateTurns(id)).filter((t) => t.idempotencyKey === key)).toHaveLength(1);
  });

  it("speech-to-text down: a calm, retryable 503, nothing saved, and the same key works once it recovers", async () => {
    const id = await atCore();
    state.stt = fakeStt(new SttError("unavailable", 503)).client;
    const key = `voice-${crypto.randomUUID()}`;
    const down = await callAudio(id, { key });
    expect(down.status).toBe(503);
    expect(down.body.code).toBe("stt_unavailable");
    expect(down.headers.get("retry-after")).toBe("2");
    expect(JSON.stringify(down.body)).not.toMatch(/groq|whisper|error/i);
    expect(await candidateTurns(id)).toHaveLength(1);
    state.stt = fakeStt().client;
    expect((await callAudio(id, { key })).status).toBe(200);
  });

  it("silence hallucinations become an empty answer, which takes the existing re-ask path", async () => {
    const id = await atCore();
    state.stt = fakeStt(sttReply("Thank you for watching.")).client;
    const r = await callAudio(id);
    expect(r.status).toBe(200);
    expect((await candidateTurns(id)).at(-1)!.text).toBe("");
    expect(r.body.message).toBe(DIDNT_CATCH[0]);
  });

  it("drops segments with a high no_speech_prob or a very low avg_logprob", async () => {
    const id = await atCore();
    state.stt = fakeStt({
      text: "ignored",
      duration: 8,
      segments: [
        { text: "Subscribe to my channel.", no_speech_prob: 0.92, avg_logprob: -0.3 },
        { text: TRANSCRIPT, no_speech_prob: 0.02, avg_logprob: -0.25 },
        { text: "la la la la la", no_speech_prob: 0.1, avg_logprob: -1.6 },
      ],
    }).client;
    await callAudio(id);
    expect((await candidateTurns(id)).at(-1)!.text).toBe(TRANSCRIPT);
  });

  it("clips under 1 second or near-silent are an empty answer without calling speech-to-text", async () => {
    const id = await atCore();
    const stt = fakeStt();
    state.stt = stt.client;
    const short = await callAudio(id, { durationMs: 600 });
    expect(short.status).toBe(200);
    expect(stt.calls).toHaveLength(0);
    expect((await candidateTurns(id)).at(-1)!.text).toBe("");
    state.user = freshUser();
    const id2 = await atCore();
    await callAudio(id2, { peakLevel: 0.001 });
    expect(stt.calls).toHaveLength(0);
  });

  it("passes the candidate's stack terms as the recognition hint", async () => {
    const id = await atCore();
    const stt = fakeStt();
    state.stt = stt.client;
    await callAudio(id);
    expect(stt.calls[0].prompt).toBe("FakeScript, FakeDB");
  });

  it("stores the answer as voice: admin-only signals, no paste rules, never logs audio or transcript", async () => {
    const id = await atCore();
    const logs: string[] = [];
    const spies = (["log", "warn", "error", "info"] as const).map((k) => vi.spyOn(console, k).mockImplementation((...a: unknown[]) => void logs.push(a.join(" "))));
    state.stt = fakeStt(new SttError("rate_limited", 429)).client;
    await callAudio(id);
    state.stt = fakeStt().client;
    await callAudio(id);
    spies.forEach((s) => s.mockRestore());
    expect(logs.join("\n")).not.toContain(TRANSCRIPT);
    const sig = (await repo.listTurnSignals(id)).at(-1)!;
    expect(sig.signals?.inputMode).toBe("voice");
    expect(sig.integrity?.map((s) => s.type)).not.toContain("paste");
  });

  it("the text route cannot claim voice to skip the paste rules", async () => {
    const id = await atCore();
    await submitAnswer(deps, state.user!.id, id, { idempotencyKey: `t-${crypto.randomUUID()}`, text: LONG_ANSWER.repeat(3), signals: { ...SIGNALS, inputMode: "voice" } });
    const sig = (await repo.listTurnSignals(id)).at(-1)!;
    expect(sig.signals?.inputMode).toBe("text");
    expect(sig.integrity?.map((s) => s.type)).toContain("paste");
  });

  it("candidate-facing responses never carry transcript, score, rubric, flag or signal text", async () => {
    const id = await atCore();
    state.stt = fakeStt(sttReply(`${TRANSCRIPT} ${HIDDEN_STRINGS.join(" ")}`)).client;
    const r = await callAudio(id);
    const raw = JSON.stringify(r.body);
    for (const h of HIDDEN_STRINGS) expect(raw).not.toContain(h);
    expect(raw).not.toMatch(/\b(transcript|score|rubric|flag|signal|evidence)s?\b/i);
  });

  it("whole answers (not chunks) keep the stricter answer limit", async () => {
    const id = await atCore();
    let last = 0;
    for (let i = 0; i < 25 && last !== 429; i++) last = (await callAudio(id, { peakLevel: 0 })).status;
    expect(last).toBe(429);
  });
});

/** Read a streamed (NDJSON) reply, or the plain JSON body. */
async function readReply(res: Response): Promise<{ streamed: boolean; events: StreamEvent[]; json: unknown }> {
  if (!(res.headers.get("content-type") ?? "").startsWith(NDJSON)) return { streamed: false, events: [], json: await res.json() };
  const events: StreamEvent[] = [];
  for await (const e of readStreamEvents(res.body!)) events.push(e);
  return { streamed: true, events, json: null };
}

const flushAfter = async () => {
  const tasks = state.after.splice(0);
  for (const t of tasks) await t();
};

describe("chunked voice answers (transcribed while the candidate talks)", () => {
  const PIECES = ["I would cache the orders list,", "and then invalidate it on every write and", "keep the TTL short."];

  it("chunks are transcribed and kept on the server; the final joins them in order through the normal pipeline", async () => {
    const id = await atCore();
    let n = 0;
    const stt = fakeStt(() => sttReply(PIECES[n++]));
    state.stt = stt.client;
    const key = `voice-${crypto.randomUUID()}`;
    const c0 = await callAudio(id, { key, extra: { part: "0" } });
    const c1 = await callAudio(id, { key, extra: { part: "1" } });
    expect(c0).toMatchObject({ status: 200, body: { received: true, tail: "trailing" } });
    expect(c1.body).toEqual({ received: true, tail: "trailing" });
    // Nothing is saved as an answer yet, and no reply is made.
    expect((await candidateTurns(id)).filter((t) => t.idempotencyKey === key)).toHaveLength(0);
    expect((await repo.listAnswerParts(id, key)).map((p) => p.part)).toEqual([0, 1]);
    const final = await callAudio(id, { key, extra: { part: "2", final: "1", parts: "3" } });
    expect(final.status).toBe(200);
    expect(Object.keys(final.body).sort()).toEqual(["done", "interviewId", "message", "progress", "status"]);
    expect((await candidateTurns(id)).at(-1)!.text).toBe(PIECES.join(" "));
    expect(stt.calls).toHaveLength(3);
    expect(await repo.listAnswerParts(id, key)).toEqual([]);
    for (const r of [c0, c1, final]) for (const p of PIECES) expect(JSON.stringify(r.body)).not.toContain(p);
  });

  it("a final without audio (the last chunk was already sent) still answers", async () => {
    const id = await atCore();
    const key = `voice-${crypto.randomUUID()}`;
    await callAudio(id, { key, extra: { part: "0" } });
    const final = await callAudio(id, { key, audio: null, extra: { final: "1", parts: "1" } });
    expect(final.status).toBe(200);
    expect((await candidateTurns(id)).at(-1)!.text).toBe(TRANSCRIPT);
  });

  it("the tail hint says only how a chunk ended, never what was said", async () => {
    const { tailOf } = await import("@/server/voice/answer-audio");
    expect(tailOf("I used a queue and")).toBe("trailing");
    expect(tailOf("So, um")).toBe("trailing");
    expect(tailOf("It depends on the load...")).toBe("trailing");
    expect(tailOf("That is how I would do it.")).toBe("complete");
    expect(tailOf("")).toBe("none");
    expect(tailOf("Should I assume one server?")).toBe("question");
    expect(tailOf("Sorry, could you repeat that")).toBe("question");
  });

  it("someone else's interview: a chunk is refused without transcribing", async () => {
    const id = await atCore();
    state.user = freshUser();
    const stt = fakeStt();
    state.stt = stt.client;
    expect((await callAudio(id, { extra: { part: "0" } })).status).toBe(404);
    expect(stt.calls).toHaveLength(0);
  });
});

describe("streamed replies (Accept: application/x-ndjson)", () => {
  const streamed = (id: string, o?: Parameters<typeof audioRequest>[1]) => {
    const req = audioRequest(id, o);
    const headers = new Headers(req.headers);
    headers.set("accept", NDJSON);
    return audioPOST(new Request(req, { headers }), ctx(id));
  };

  it("voice: sentences stream first, then the turn; the joined sentences are the message", async () => {
    const id = await atCore();
    llm.queue("brain", brainReply({ decision: "probe_gap", say: "Okay. So what happens when the cache is cold?" }));
    const r = await readReply(await streamed(id));
    expect(r.streamed).toBe(true);
    const says = r.events.filter((e) => e.type === "say").map((e) => (e as { text: string }).text);
    expect(says).toEqual(["Okay.", "So what happens when the cache is cold?"]);
    const turn = r.events.at(-1)!;
    expect(turn.type).toBe("turn");
    expect((turn as { turn: { message: string } }).turn.message).toBe(says.join(" "));
    const allowed = new Set<string>([...CANDIDATE_RESPONSE_FIELDS, ...STREAM_EVENT_FIELDS]);
    for (const e of r.events) for (const k of allKeys(e)) expect(allowed.has(k), k).toBe(true);
    expect(JSON.stringify(r.events)).not.toContain(TRANSCRIPT);
  });

  it("text: the same stream; scoring runs after the response", async () => {
    const id = await atCore();
    const res = await textPOST(
      new Request(`http://localhost/api/interviews/${id}/answer`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: NDJSON, host: "localhost", origin: "http://localhost" },
        body: JSON.stringify({ idempotencyKey: `text-${crypto.randomUUID()}`, text: LONG_ANSWER }),
      }),
      ctx(id),
    );
    const r = await readReply(res);
    expect(r.streamed).toBe(true);
    expect(r.events.at(-1)!.type).toBe("turn");
    const scorerBefore = llm.count("scorer");
    await flushAfter();
    expect(llm.count("scorer")).toBe(scorerBefore + 1);
  });

  it("a failure before anything is spoken is a normal problem response", async () => {
    const id = await atCore();
    state.stt = fakeStt(new SttError("unavailable", 503)).client;
    const res = await streamed(id);
    expect(res.status).toBe(503);
    expect(res.headers.get("content-type")).toContain("application/problem+json");
  });

  it("a chunk acknowledgement stays plain JSON even when streaming is asked for", async () => {
    const id = await atCore();
    const res = await streamed(id, { extra: { part: "0" } });
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(await res.json()).toEqual({ received: true, tail: "complete" });
  });
});

describe("Groq speech-to-text client", () => {
  const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json", host: "localhost", origin: "http://localhost" } });
  const audio = new Blob([webm()], { type: "audio/webm" });

  it("sends whisper settings: model, language en, temperature 0, verbose_json, prompt", async () => {
    let form: FormData | null = null;
    let url = "";
    const stt = createGroqStt({
      baseUrl: "https://api.example.test/v1/",
      apiKey: "test-key",
      model: "whisper-large-v3-turbo",
      fetch: (async (u: string, init: RequestInit) => {
        url = u;
        form = init.body as FormData;
        return ok({ text: "hello there", duration: 2, segments: [] });
      }) as never,
    });
    const r = await stt.transcribe({ audio, filename: "answer.webm", prompt: "React, Postgres" });
    expect(url).toBe("https://api.example.test/v1/audio/transcriptions");
    expect(form!.get("model")).toBe("whisper-large-v3-turbo");
    expect(form!.get("language")).toBe("en");
    expect(form!.get("temperature")).toBe("0");
    expect(form!.get("response_format")).toBe("verbose_json");
    expect(form!.get("prompt")).toBe("React, Postgres");
    expect(r).toEqual({ text: "hello there", duration: 2, segments: [] });
  });

  it("retries 429 and 5xx with backoff (Retry-After honoured, capped), then succeeds", async () => {
    const statuses = [429, 503];
    const sleeps: number[] = [];
    const stt = createGroqStt({
      baseUrl: "https://api.example.test/v1",
      apiKey: "k",
      model: "m",
      sleep: async (ms) => void sleeps.push(ms),
      random: () => 0.5,
      fetch: (async () => {
        const s = statuses.shift();
        if (s === 429) return new Response("{}", { status: 429, headers: { "retry-after": "60" } });
        if (s) return new Response("{}", { status: s });
        return ok({ text: "fine" });
      }) as never,
    });
    expect((await stt.transcribe({ audio, filename: "a.webm" })).text).toBe("fine");
    expect(sleeps).toEqual([5000, VOICE_CONFIG.stt.retryBaseMs * 2]);
  });

  it("gives up after the configured retries, and never retries a 400", async () => {
    let calls = 0;
    const failing = createGroqStt({ baseUrl: "https://x.test", apiKey: "k", model: "m", sleep: async () => {}, fetch: (async () => (calls++, new Response("{}", { status: 500 }))) as never });
    await expect(failing.transcribe({ audio, filename: "a.webm" })).rejects.toMatchObject({ kind: "unavailable" });
    expect(calls).toBe(VOICE_CONFIG.stt.retries + 1);
    calls = 0;
    const bad = createGroqStt({ baseUrl: "https://x.test", apiKey: "k", model: "m", sleep: async () => {}, fetch: (async () => (calls++, new Response("{}", { status: 400 }))) as never });
    await expect(bad.transcribe({ audio, filename: "a.webm" })).rejects.toMatchObject({ kind: "bad_request" });
    expect(calls).toBe(1);
  });

  it("network errors are retried too", async () => {
    let calls = 0;
    const stt = createGroqStt({
      baseUrl: "https://x.test",
      apiKey: "k",
      model: "m",
      sleep: async () => {},
      fetch: (async () => {
        calls += 1;
        if (calls === 1) throw new TypeError("fetch failed");
        return ok({ text: "back" });
      }) as never,
    });
    expect((await stt.transcribe({ audio, filename: "a.webm" })).text).toBe("back");
  });
});

describe("hallucination guard and recognition hint", () => {
  it("known silence phrases are empty answers; real answers pass", () => {
    for (const t of ["Thank you for watching!", "thanks for watching.", "Thank you.", "you", "Subtitles by the Amara.org community", "[Music]", "  ", "Bye."]) {
      expect(isKnownHallucination(t), t).toBe(true);
    }
    expect(isKnownHallucination(TRANSCRIPT)).toBe(false);
    expect(isKnownHallucination("Thank you for the question, I would start with the logs.")).toBe(false);
  });

  it("clips shorter than a second are empty even with text", () => {
    expect(cleanTranscript(sttReply(TRANSCRIPT, { duration: 0.6 }))).toBe("");
    expect(cleanTranscript(sttReply(TRANSCRIPT, { duration: null }))).toBe(TRANSCRIPT);
    expect(cleanTranscript({ text: "  hello   there  world ", duration: 3, segments: [] })).toBe("hello there world");
  });

  it("repetition loops (high compression ratio) are dropped", () => {
    expect(cleanTranscript({ text: "", duration: 9, segments: [{ text: "the the the the the the", compression_ratio: 4.1 }] })).toBe("");
  });

  it("the stack hint is sanitized and at most 200 characters", () => {
    expect(whisperPrompt(["React", "Node.js", "C#", "<script>alert(1)</script>", "Postgres"])).toBe("React, Node.js, C#, script alert 1 /script, Postgres");
    expect(whisperPrompt([])).toBeUndefined();
    expect(whisperPrompt(null)).toBeUndefined();
    const long = whisperPrompt(Array.from({ length: 40 }, (_, i) => `Framework${i}`))!;
    expect(long.length).toBeLessThanOrEqual(VOICE_CONFIG.stt.promptMaxChars);
  });
});

describe("scorer prompt and integrity for voice", () => {
  it("the scorer reads speech-to-text for meaning and never penalizes odd words (since scorer-v2)", () => {
    const system = buildScorerMessages({ level: "junior", questionText: "Q", rubric: [{ criterion: "c", description: "d", weight: 1 }], keyPoints: [], transcript: [] })[0].content;
    expect(system).toContain("Voice answers are machine speech-to-text and may contain recognition errors");
    expect(system).toContain("read for meaning and never penalize odd words");
    expect(SCORER_PROMPT.version).toBe("scorer-v3");
    expect(PROMPTS.scorer.version).toBe("scorer-v3");
  });

  it("voice answers skip paste and instant_long_answer, keep focus_lost and long_gap", () => {
    const signals: RawSignals = { answerMs: 600_000, focusLostCount: 4, focusLostMs: 40_000, focusEvents: [], pasteCount: 2, pastedChars: 500, typedChars: 0 };
    const text = deriveIntegrity({ signals, answerChars: 900, serverAnswerMs: 600_000 }).map((s) => s.type).sort();
    expect(text).toEqual(["focus_lost", "long_gap", "paste"]);
    const quick = deriveIntegrity({ signals: { ...signals, pasteCount: 0, pastedChars: 0, answerMs: 5000 }, answerChars: 900, serverAnswerMs: 5000 });
    expect(quick.map((s) => s.type)).toContain("instant_long_answer");
    const voice = deriveIntegrity({ signals, answerChars: 900, serverAnswerMs: 600_000, inputMode: "voice" }).map((s) => s.type).sort();
    expect(voice).toEqual(["focus_lost", "long_gap"]);
    const quickVoice = deriveIntegrity({ signals: { ...signals, answerMs: 5000 }, answerChars: 900, serverAnswerMs: 5000, inputMode: "voice" });
    expect(quickVoice.map((s) => s.type)).not.toContain("instant_long_answer");
  });
});
