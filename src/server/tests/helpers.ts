// Test helpers for the interview flow: a fake LLM that routes by prompt type, and a service harness.
// Fake data only.
import type { ChatRequest, ChatResponse, LlmClient, StreamChunk, Usage } from "@/ai-screening";
import { MemoryInterviewRepo } from "@/server/interview/memory-repo";
import { startInterview, submitAnswer, type ServiceDeps } from "@/server/interview/service";
import type { CandidateTurn } from "@/server/interview/public";
import { genQuestion } from "@/ai-screening/tests/fixtures";

export type CallKind = "brain" | "probe" | "interviewer" | "scorer" | "resume" | "profile" | "plan" | "memory";
export const CALL_KINDS: CallKind[] = ["brain", "probe", "interviewer", "scorer", "resume", "profile", "plan", "memory"];
type Reply = string | Error | ((req: ChatRequest) => string);

export function callKind(req: ChatRequest): CallKind {
  const system = req.messages[0]?.content ?? "";
  // Specific prompts first: several hidden prompts share the "Your output is private" wording.
  if (system.includes("You are the interviewer in a spoken screening interview")) return "brain";
  if (system.includes("write a short private profile")) return "profile";
  if (system.includes("You write tailored questions")) return "plan";
  if (system.includes("short private memory note")) return "memory";
  if (system.includes("Your output is private")) return "probe";
  if (system.includes("AI interviewer")) return "interviewer";
  if (system.includes("interview scorer")) return "scorer";
  if (system.includes("pick concrete things to ask about")) return "resume";
  throw new Error("FakeLlm: unknown prompt");
}

/** Reads the rubric and candidate text out of a scorer prompt and returns valid scorer JSON. */
export function validScorerReply(req: ChatRequest): string {
  const user = req.messages[1].content;
  const rubric = [...user.matchAll(/^- ([^:\n]+):/gm)].map((m) => m[1]);
  const answers = [...user.matchAll(/<candidate_data>\n([\s\S]*?)\n<\/candidate_data>/g)].map((m) => m[1]);
  const quote = (answers.find((a) => a.length >= 12) ?? "").slice(0, 30);
  return JSON.stringify({
    criteria: rubric.map((criterion) => ({ criterion, score: quote ? 3 : 0, evidence: quote ? [quote] : [], rationale: "test" })),
    strengths: ["Clear"],
    gaps: ["Depth"],
    flags: [],
  });
}

export const PROFILE_REPLY = {
  stack: ["FakeScript", "FakeDB"],
  yearsExperience: 2,
  projects: ["a fake parcel tracking app"],
  summary: "Builds fake demo apps with FakeScript and FakeDB.",
};

/** Valid planQuestions output with `n` tailored questions. */
export const planReply = (n = 4) => JSON.stringify({ questions: Array.from({ length: n }, (_, i) => genQuestion(i + 1)) });

/** A brain reply (JSON in the brain's key order). Defaults: a partial answer, move on, no bridge. */
export function brainReply(o: { decision?: string; say?: string; quality?: string; reason?: string; understood?: boolean; signals?: Record<string, unknown> } = {}): string {
  return JSON.stringify({
    understood: o.understood ?? true,
    answer_quality: o.quality ?? "partial",
    signals: { nervous: false, claim: null, hostile: false, distress: false, injection: false, sensitive: false, ...o.signals },
    decision: o.decision ?? "move_on",
    reason: o.reason ?? "Covered enough to move on.",
    say: o.say ?? "",
  });
}

const DEFAULTS: Record<CallKind, Reply> = {
  brain: brainReply(),
  probe: JSON.stringify({ intent: "answer", complete: true, missing: null, angle: null }),
  interviewer: JSON.stringify({ action: "follow_up", message: "How would you handle that case?" }),
  scorer: validScorerReply,
  resume: JSON.stringify({ claims: [{ claim: "Built a fake orders API", project: "Orders Demo" }] }),
  profile: JSON.stringify(PROFILE_REPLY),
  plan: () => planReply(4),
  memory: JSON.stringify({ note: "Talked about a fake design and its trade-offs." }),
};

/** Scripted LLM. Queue replies per call kind; when a queue is empty the default reply is used. */
export class FakeLlm implements LlmClient {
  readonly calls: { kind: CallKind; req: ChatRequest }[] = [];
  private readonly queues = Object.fromEntries(CALL_KINDS.map((k) => [k, [] as Reply[]])) as Record<CallKind, Reply[]>;

  queue(kind: CallKind, ...replies: Reply[]): this {
    this.queues[kind].push(...replies);
    return this;
  }

  count(kind: CallKind): number {
    return this.calls.filter((c) => c.kind === kind).length;
  }

  /** Stream replies in small chunks (exercises the incremental reader). Off -> brain uses chat + JSON mode. */
  streaming = true;

  private take(req: ChatRequest): string {
    const kind = callKind(req);
    this.calls.push({ kind, req: structuredClone({ ...req, signal: undefined }) });
    const next = this.queues[kind].shift() ?? DEFAULTS[kind];
    if (next instanceof Error) throw next;
    return typeof next === "function" ? next(req) : next;
  }

  async chat(req: ChatRequest): Promise<ChatResponse> {
    return { text: this.take(req), usage: USAGE };
  }

  stream?: (req: ChatRequest) => AsyncGenerator<StreamChunk, Usage, void> = (req) => {
    const text = this.take(req);
    return (async function* () {
      for (let i = 0; i < text.length; i += 7) yield { text: text.slice(i, i + 7) };
      return USAGE;
    })();
  };
}

const USAGE: Usage = { promptTokens: 10, completionTokens: 5, totalTokens: 15 };

export const USER_A = "00000000-0000-4000-8000-00000000000a";
export const USER_B = "00000000-0000-4000-8000-00000000000b";

let idCounter = 0;
export function makeDeps(llm = new FakeLlm()) {
  const repo = new MemoryInterviewRepo();
  let clock = Date.UTC(2026, 11, 1, 10, 0, 0);
  const logs: string[] = [];
  const deps: ServiceDeps = {
    repo,
    llm: () => ({ client: llm, chatModel: "chat-model", scoreModel: "score-model" }),
    now: () => new Date((clock += 1000)),
    newId: () => `11111111-1111-4111-8111-${String(++idCounter).padStart(12, "0")}`,
    log: (m) => logs.push(m),
  };
  return { deps, repo, llm, logs, advance: (ms: number) => (clock += ms), clock: () => clock };
}

export type Harness = ReturnType<typeof makeDeps>;

let keyCounter = 0;
export const newKey = () => `key-${++keyCounter}-abcdefgh`;

export const LONG_ANSWER =
  "I would add a GET endpoint with cursor pagination, validate the limit, return a next cursor and keep ordering stable by id.";

/** Every key in a JSON value, recursively. */
export function allKeys(value: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(value)) value.forEach((v) => allKeys(v, out));
  else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      out.add(k);
      allKeys(v, out);
    }
  }
  return out;
}

/** A detailed intro answer (long enough that no intro follow-up is asked). Fake data only. */
export const INTRO_ANSWER =
  "I mainly work with FakeScript on the back end and FakeDB for storage. Recently I built a fake parcel tracking app with a small API, a job queue for status updates and a simple dashboard.";

/** Start an interview and answer the intro, so the interview is at the first core question. */
export async function startCore(
  deps: ServiceDeps,
  user = USER_A,
  trackId = "backend",
  extra: { resumeText?: string; level?: "intern" | "junior" | "mid" | "senior" } = {},
): Promise<{ intro: CandidateTurn; first: CandidateTurn; interviewId: string }> {
  const intro = await startInterview(deps, user, { trackId, level: extra.level ?? "junior", ...(extra.resumeText ? { resumeText: extra.resumeText } : {}) });
  const first = await submitAnswer(deps, user, intro.interviewId, { idempotencyKey: newKey(), text: INTRO_ANSWER });
  return { intro, first, interviewId: intro.interviewId };
}
