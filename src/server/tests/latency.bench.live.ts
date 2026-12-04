// Server-side latency per turn against the real Groq API: `npm run bench:latency` (never part of
// `npm test`). Reads .env.local, never prints the key. Fake candidate, fake answers, in-memory repo.
//
// Measures, per answer: the time from the request reaching the service to the first spoken sentence
// (what the candidate waits for once the turn has ended) and to the complete reply, plus Groq
// speech-to-text time for one answer chunk. The browser-side part (end-of-turn detection, first audio)
// is measured by `npm run qa:voice`; the full chain is reported in HANDOFF.md.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { describe, it } from "vitest";
import { createGroqClient } from "@/ai-screening";
import { startInterview, submitAnswer } from "@/server/interview/service";
import { createGroqStt } from "@/server/voice/stt";
import { INTRO_ANSWER, USER_A, makeDeps, newKey } from "./helpers";

if (existsSync(".env.local")) process.loadEnvFile(".env.local");
const env = process.env;
const configured = Boolean(env.GROQ_API_KEY?.trim() && env.GROQ_BASE_URL && env.GROQ_MODEL_CHAT && env.GROQ_MODEL_SCORE);
const BRAIN = env.BENCH_BRAIN_MODEL ?? env.GROQ_MODEL_BRAIN ?? env.GROQ_MODEL_CHAT ?? "";
const ROUNDS = Number(env.BENCH_ROUNDS ?? 2);
/** Pause between answers, like a person answering (keeps the run under Groq's per-minute token limits). */
const TURN_GAP_MS = Number(env.BENCH_TURN_GAP_MS ?? 20_000);

const ANSWERS = [
  "I'd expose GET /orders with a limit and a cursor, cap the limit at a hundred, and sort by created time plus id so pages stay stable.",
  "Honestly I'm not sure. I think you'd add an index maybe?",
  "Can you repeat that?",
  "We had a queue for status updates, and when it backed up I added retries with backoff and a dead letter queue so one bad message couldn't block the rest.",
  "I'd probably cache it, um, in Redis I guess, with a short expiry.",
  "What do you mean by consistency here?",
  "I would log the request id everywhere and add a dashboard for error rates, then alert on the p99 latency.",
];

const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))] : NaN;
};

describe.skipIf(!configured)("bench: server latency per turn", () => {
  it(
    "time to the first sentence and to the full reply, and speech-to-text per chunk",
    async () => {
      const client = createGroqClient({
        baseUrl: env.GROQ_BASE_URL!,
        apiKey: env.GROQ_API_KEY!,
        models: { chat: env.GROQ_MODEL_CHAT!, score: env.GROQ_MODEL_SCORE! },
        reasoningEffort: "low",
        timeoutMs: 25_000,
        maxRetries: 2,
      });
      const turns: { round: number; kind: string; firstSentenceMs: number | null; totalMs: number; sentences: number }[] = [];
      for (let round = 0; round < ROUNDS; round++) {
        const h = makeDeps();
        const tasks: Promise<unknown>[] = [];
        const deps = {
          ...h.deps,
          llm: () => ({ client, chatModel: env.GROQ_MODEL_CHAT!, scoreModel: env.GROQ_MODEL_SCORE!, brainModel: BRAIN }),
          // Like production: planning, scoring and notes run after the reply.
          defer: (t: () => Promise<unknown>) => void tasks.push(t()),
        };
        const intro = await startInterview(deps, USER_A, { trackId: "backend", level: "junior" });
        const answers = [INTRO_ANSWER, ...ANSWERS];
        for (const [i, text] of answers.entries()) {
          let first: number | null = null;
          let n = 0;
          const t0 = performance.now();
          const turn = await submitAnswer(deps, USER_A, intro.interviewId, { idempotencyKey: newKey(), text }, {
            inputMode: "voice",
            onSentence: () => {
              n += 1;
              first ??= performance.now() - t0;
            },
          });
          turns.push({ round, kind: i === 0 ? "intro" : text.slice(0, 24), firstSentenceMs: first, totalMs: performance.now() - t0, sentences: n });
          // Background work finishes before the next answer (a person takes longer than that to answer).
          await Promise.allSettled(tasks.splice(0));
          if (turn.done) break;
          await new Promise((r) => setTimeout(r, TURN_GAP_MS));
        }
      }

      // Speech-to-text for one ~4 s chunk of the fake-mic recording (generated speech, no real person).
      const stt: number[] = [];
      const wav = ".qa/voice/fake-mic.wav";
      if (existsSync(wav) && env.GROQ_MODEL_STT) {
        const s = createGroqStt({ baseUrl: env.GROQ_BASE_URL!, apiKey: env.GROQ_API_KEY!, model: env.GROQ_MODEL_STT });
        const buf = readFileSync(wav);
        for (let i = 0; i < 4; i++) {
          const t0 = performance.now();
          await s.transcribe({ audio: new Blob([buf], { type: "audio/wav" }), filename: "chunk.wav" }).catch(() => null);
          stt.push(performance.now() - t0);
        }
      }

      const firsts = turns.map((t) => t.firstSentenceMs).filter((x): x is number => x !== null);
      const totals = turns.map((t) => t.totalMs);
      const summary = {
        brainModel: BRAIN,
        turns: turns.length,
        withSentence: firsts.length,
        firstSentenceP50: Math.round(pct(firsts, 50)),
        firstSentenceP90: Math.round(pct(firsts, 90)),
        totalP50: Math.round(pct(totals, 50)),
        totalP90: Math.round(pct(totals, 90)),
        sttChunkP50: Math.round(pct(stt, 50)),
        sttChunkP90: Math.round(pct(stt, 90)),
      };
      mkdirSync(".qa/bench", { recursive: true });
      const file = `.qa/bench/latency-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
      writeFileSync(file, JSON.stringify({ summary, turns, stt }, null, 2));
      console.log(`\nresults: ${file}`);
      console.log(JSON.stringify(summary, null, 2));
    },
    40 * 60_000,
  );
});
