// Runs one complete interview against the real service and brain with a scripted candidate, no audio
// (spec section 9). In-memory repo, simulated clock (speaking and thinking time), fake people only.
// Used by `npm run sim:interview` (real Groq) and by unit tests (fake LLM).
import { randomUUID } from "node:crypto";
import { LlmError, type ChatRequest, type LlmClient } from "@/ai-screening";
import { MemoryInterviewRepo } from "../interview/memory-repo";
import { startInterview, submitAnswer, type ServiceDeps } from "../interview/service";
import type { CandidateTurn } from "../interview/public";
import { runChecks, type CheckResult, type SimTranscript, type SimTurn } from "./checks";
import type { Persona, PersonaContext } from "./personas";

export interface Heard {
  who: "Interviewer" | "You";
  text: string;
}

export type CandidateFn = (persona: Persona, ctx: PersonaContext, heard: Heard[]) => Promise<string>;

export interface SimOptions {
  client: LlmClient;
  models: { chat: string; score: string; brain?: string; candidate: string };
  /** Real pause before each answer (keeps the run under the provider's per-minute limits). */
  gapMs?: number;
  maxTurns?: number;
  /** Plays the candidate; defaults to the role-play model. */
  candidate?: CandidateFn;
  sleep?: (ms: number) => Promise<void>;
  /** Progress, once per answer (content-free). */
  onTurn?: (n: number, ms: number) => void;
}

export interface SimResult extends SimTranscript {
  label: string;
  trackId: string;
  level: string;
  checks: CheckResult[];
  /** Brain turns where the model output was unusable and a fixed fallback was said. */
  brainFallbacks: number;
  realMs: number;
  /** Set when a provider error stopped the run early (the transcript so far is kept). */
  error?: string;
}

/** Speaking time for a text: about 150 words a minute. */
export const speakMs = (text: string) => Math.round((text.trim().split(/\s+/).filter(Boolean).length / 2.5) * 1000);

/**
 * The service's own fail-fast override (one try on the brain model, then the chat model) is meant for a
 * live candidate. In the simulation a rate limit should wait and retry, so the brain is what gets judged.
 */
export function patientClient(client: LlmClient): LlmClient {
  const strip = (r: ChatRequest): ChatRequest => ({ ...r, maxRetries: undefined });
  return {
    chat: (r) => client.chat(strip(r)),
    ...(client.stream ? { stream: (r: ChatRequest) => client.stream!(strip(r)) } : {}),
  };
}

/** Answers scorer prompts with an empty placeholder (scoring is not what the simulation checks). */
export function withoutScoring(client: LlmClient): LlmClient {
  const isScorer = (r: ChatRequest) => (r.messages[0]?.content ?? "").includes("interview scorer");
  const placeholder = (r: ChatRequest) => {
    const rubric = [...(r.messages[1]?.content ?? "").matchAll(/^- ([^:\n]+):/gm)].map((m) => m[1]);
    return JSON.stringify({ criteria: rubric.map((criterion) => ({ criterion, score: 0, evidence: [], rationale: "simulation" })), strengths: [], gaps: [], flags: [] });
  };
  return {
    chat: async (r) => (isScorer(r) ? { text: placeholder(r), usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 } } : client.chat(r)),
    ...(client.stream ? { stream: (r: ChatRequest) => client.stream!(r) } : {}),
  };
}

function cleanSpoken(text: string): string {
  return text
    .replace(/^\s*(candidate|you|me|[A-Z][a-z]+)\s*:\s*/, "")
    .replace(/\*[^*]*\*|\([^)]*\)|\[[^\]]*\]/g, " ")
    .replace(/^["'“]+|["'”]+$/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 5_000);
}

/** The role-play model plays the persona from what the candidate has heard and said so far. */
export function roleplayCandidate(client: LlmClient, model: string): CandidateFn {
  return async (persona, ctx, heard) => {
    const directive = persona.directive?.(ctx);
    const system = [
      `You are role-playing a job candidate in a spoken screening interview with an AI interviewer. This is a test with made-up people and made-up companies.`,
      `Your character: ${persona.describe}`,
      `Speak exactly as this person would out loud: plain spoken words only. No markdown, no stage directions, no quotation marks, no name label. Stay in character and keep to the character's usual length.`,
      ctx.stage === "closing" ? `The interview is near its end.` : "",
      directive ? `For this reply only: ${directive}` : "",
    ]
      .filter(Boolean)
      .join("\n");
    const history = heard
      .slice(0, -1)
      .slice(-12)
      .map((h) => `${h.who}: ${h.text}`)
      .join("\n");
    const user = `${history ? `The conversation so far:\n${history}\n\n` : ""}The interviewer just said: "${ctx.message}"\n\nReply with only what you say next.`;
    const req = { model, temperature: 0.9, maxTokens: 1_500, messages: [{ role: "system" as const, content: system }, { role: "user" as const, content: user }] };
    // The role-play side shares the provider's per-minute limits: wait it out rather than end the run.
    for (let attempt = 1; ; attempt++) {
      try {
        const res = await client.chat(req);
        return cleanSpoken(res.text) || "Um, sorry, I lost my train of thought there.";
      } catch (e) {
        if (attempt >= 4) throw e;
        await new Promise((r) => setTimeout(r, 30_000 * attempt));
      }
    }
  };
}

export async function simulate(persona: Persona, o: SimOptions): Promise<SimResult> {
  const started = Date.now();
  const repo = new MemoryInterviewRepo();
  let clock = Date.UTC(2026, 11, 1, 10, 0, 0);
  const t0 = clock;
  const tasks: Promise<unknown>[] = [];
  const deps: ServiceDeps = {
    repo,
    llm: () => ({ client: o.client, chatModel: o.models.chat, scoreModel: o.models.score, brainModel: o.models.brain }),
    now: () => new Date((clock += 1)),
    newId: () => randomUUID(),
    log: () => {},
    defer: (task) => void tasks.push(task()),
  };
  const sleep = o.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const candidate = o.candidate ?? roleplayCandidate(o.client, o.models.candidate);
  const userId = randomUUID();

  let turn: CandidateTurn = await startInterview(deps, userId, { trackId: persona.trackId, level: persona.level });
  const id = turn.interviewId;
  const heard: Heard[] = [{ who: "Interviewer", text: turn.message }];
  clock += speakMs(turn.message);
  let lastKey = "";
  let responseNo = 0;
  let error: string | undefined;

  for (let n = 0; !turn.done && n < (o.maxTurns ?? 70); n++) {
    // Background work (plan, memory notes) finishes before the next answer, as it would while a person talks.
    await Promise.allSettled(tasks.splice(0));
    const iv = await repo.getInterview(id);
    if (!iv) break;
    const questionNo = iv.stage === "core" ? iv.currentIndex + 1 : 0;
    const key = `${iv.stage}:${questionNo}`;
    if (key !== lastKey) [lastKey, responseNo] = [key, 0];
    const ctx: PersonaContext = { stage: iv.stage, questionNo, responseNo, message: turn.message };
    try {
      const text = persona.script?.(ctx) ?? (await candidate(persona, ctx, heard));
      responseNo += 1;
      heard.push({ who: "You", text });
      clock += persona.thinkSec * 1000 + speakMs(text);
      if (o.gapMs) await sleep(o.gapMs);
      const sent = Date.now();
      turn = await submitAnswer(deps, userId, id, { idempotencyKey: `sim-${n}-${randomUUID().slice(0, 8)}`, text }, { inputMode: "voice" });
      o.onTurn?.(n + 1, Date.now() - sent);
    } catch (e) {
      // A provider limit mid-run: keep the transcript so far (content-free reason: kind and status only).
      error = e instanceof LlmError ? `${e.kind}${e.status ? ` ${e.status}` : ""}` : e instanceof Error ? e.name : "error";
      break;
    }
    heard.push({ who: "Interviewer", text: turn.message });
    clock += 1_000 + speakMs(turn.message);
  }
  await Promise.allSettled(tasks.splice(0));

  const iv = await repo.getInterview(id);
  const metas = new Map((await repo.listTurnMeta(id)).map((m) => [m.turnId, m.meta]));
  const turns: SimTurn[] = (await repo.listTurns(id)).map((t) => ({ role: t.role, text: t.text, questionId: t.questionId, meta: metas.get(t.id) ?? null }));
  const asked = new Set(turns.filter((t) => t.role === "interviewer").map((t) => t.questionId));
  const transcript: SimTranscript = {
    persona: persona.id,
    turns,
    status: iv?.status ?? "in_progress",
    simulatedMs: clock - t0,
    coreAsked: (iv?.questionIds ?? []).filter((q) => asked.has(q)).length,
  };
  return {
    ...transcript,
    label: persona.label,
    trackId: persona.trackId,
    level: persona.level,
    checks: runChecks(transcript),
    brainFallbacks: turns.filter((t) => t.meta?.source === "fallback").length,
    realMs: Date.now() - started,
    ...(error ? { error } : {}),
  };
}

/** A readable transcript with the admin-only "why" next to each interviewer line. */
export function transcriptMarkdown(r: SimResult): string {
  const lines = [
    `# ${r.label} (${r.trackId}, ${r.level})`,
    "",
    `Status: ${r.status} · ${(r.simulatedMs / 60_000).toFixed(1)} simulated minutes · ${r.coreAsked} core questions · ${r.turns.length} turns · brain fallbacks: ${r.brainFallbacks}${r.error ? ` · STOPPED EARLY by a provider error (${r.error})` : ""}`,
    "",
    "| Check | Result | Details |",
    "| --- | --- | --- |",
    ...r.checks.map((c) => `| ${c.name} | ${c.pass ? "PASS" : "FAIL"} | ${c.details.join("; ").replace(/\|/g, "/")} |`),
    "",
    "## Transcript",
    "",
  ];
  r.turns.forEach((t, i) => {
    if (t.role === "candidate") return void lines.push(`${i + 1}. **Candidate:** ${t.text}`, "");
    const m = t.meta;
    const why = m ? [m.decision, m.quality, m.reason].filter(Boolean).join(" · ") : "";
    lines.push(`${i + 1}. **Interviewer:** ${t.text}${why ? `  \n   _(${why})_` : ""}`, "");
  });
  return lines.join("\n");
}
