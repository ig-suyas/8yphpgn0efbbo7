// `npm run sim:interview`: complete interviews with scripted LLM candidates against the real brain
// (spec section 9). Never part of `npm test`. Reads .env.local, never prints the key. Fake people only.
//
// Env: SIM_PERSONAS=strong,nervous (default all), SIM_RUN=before (output folder, default "latest"),
// SIM_GAP_MS (pause before each answer, default 2500), SIM_CANDIDATE_MODEL (default the chat model),
// SIM_CHAT_MODEL (plan and memory notes; default the chat model), SIM_SCORE=1 to run the real scorer too (off by default: scoring is not what this checks).
// Output: .qa/sim/<run>/<persona>.md and .json, summary.md and summary.json (gitignored).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "vitest";
import { createGroqClient, LlmError } from "@/ai-screening";
import { runChecks } from "./checks";
import { PERSONAS } from "./personas";
import { patientClient, simulate, transcriptMarkdown, withoutScoring, type SimResult } from "./run";

if (existsSync(".env.local")) process.loadEnvFile(".env.local");
const env = process.env;
const configured = Boolean(env.GROQ_API_KEY?.trim() && env.GROQ_BASE_URL && env.GROQ_MODEL_CHAT && env.GROQ_MODEL_SCORE);

/** The table for a run folder (also used by SIM_RECHECK). */
function writeSummary(dir: string, results: SimResult[], about: string) {
  const names = results[0]?.checks.map((c) => c.name) ?? [];
  const summary = [
    `# Simulation run "${path.basename(dir)}" (${about})`,
    "",
    `| Persona | Status | Minutes | Turns | Core | ${names.map((_, i) => `C${i + 1}`).join(" | ")} |`,
    `| --- | --- | --- | --- | --- | ${names.map(() => "---").join(" | ")} |`,
    ...results.map(
      (r) =>
        `| ${r.label} | ${r.status} | ${(r.simulatedMs / 60_000).toFixed(1)} | ${r.turns.length} | ${r.coreAsked} | ${r.checks.map((c) => (c.pass ? "pass" : "**FAIL**")).join(" | ")} |`,
    ),
    "",
    ...names.map((n, i) => `C${i + 1}: ${n}`),
    "",
  ].join("\n");
  writeFileSync(path.join(dir, "summary.md"), summary);
  writeFileSync(path.join(dir, "summary.json"), JSON.stringify(results.map((r) => ({ persona: r.persona, status: r.status, checks: r.checks })), null, 2));
  console.log(`\n${summary}\nTranscripts in ${dir}`);
}

// SIM_RECHECK=before,after: re-run the current checks on saved transcripts (no API calls), so runs
// made before a check changed are judged by the same rules.
describe.skipIf(!env.SIM_RECHECK)("sim: re-check saved transcripts", () => {
  it("re-runs the checks on every saved transcript", () => {
    for (const run of env.SIM_RECHECK!.split(",").map((s) => s.trim()).filter(Boolean)) {
      const dir = path.join(".qa", "sim", run);
      const results = PERSONAS.map((p) => path.join(dir, `${p.id}.json`))
        .filter((f) => existsSync(f))
        .map((f) => {
          const r = JSON.parse(readFileSync(f, "utf8")) as SimResult;
          const checked = { ...r, checks: runChecks(r) };
          writeFileSync(f, JSON.stringify(checked, null, 2));
          writeFileSync(f.replace(/\.json$/, ".md"), transcriptMarkdown(checked));
          return checked;
        });
      writeSummary(dir, results, "re-checked");
    }
  });
});

describe.skipIf(!configured || !!env.SIM_RECHECK)("sim: complete interviews with scripted candidates", () => {
  it("runs every persona, checks each transcript and writes them to .qa/sim/", async () => {
    const wanted = env.SIM_PERSONAS?.split(",").map((s) => s.trim()).filter(Boolean);
    const personas = wanted?.length ? PERSONAS.filter((p) => wanted.includes(p.id)) : PERSONAS;
    const dir = path.join(".qa", "sim", env.SIM_RUN || "latest");
    mkdirSync(dir, { recursive: true });

    const groq = createGroqClient({
      baseUrl: env.GROQ_BASE_URL!,
      apiKey: env.GROQ_API_KEY!,
      models: { chat: env.GROQ_MODEL_CHAT!, score: env.GROQ_MODEL_SCORE! },
      reasoningEffort: "low",
      timeoutMs: 40_000,
      maxRetries: 6,
      maxRetryAfterMs: 65_000,
    });
    const client = env.SIM_SCORE === "1" ? patientClient(groq) : withoutScoring(patientClient(groq));
    const models = {
      chat: env.SIM_CHAT_MODEL || env.GROQ_MODEL_CHAT!,
      score: env.GROQ_MODEL_SCORE!,
      brain: env.GROQ_MODEL_BRAIN || undefined,
      candidate: env.SIM_CANDIDATE_MODEL || env.GROQ_MODEL_CHAT!,
    };

    const results: SimResult[] = [];
    for (const persona of personas) {
      let r: SimResult;
      try {
        const onTurn = (n: number, ms: number) => void process.stderr.write(`  ${persona.id} answer ${n}: reply in ${ms} ms\n`);
        r = await simulate(persona, { client, models, gapMs: Number(env.SIM_GAP_MS ?? 2_500), onTurn });
      } catch (e) {
        // Content-free: the error kind and status only (never a request or the key).
        const detail = e instanceof LlmError ? `${e.kind}${e.status ? ` ${e.status}` : ""}` : e instanceof Error ? e.name : "error";
        console.log(`${persona.id}: FAILED (${detail})`);
        continue;
      }
      results.push(r);
      writeFileSync(path.join(dir, `${persona.id}.md`), transcriptMarkdown(r));
      writeFileSync(path.join(dir, `${persona.id}.json`), JSON.stringify(r, null, 2));
      const failed = r.checks.filter((c) => !c.pass).map((c) => c.name);
      console.log(
        `${persona.id.padEnd(10)} ${r.status.padEnd(10)} ${(r.simulatedMs / 60_000).toFixed(1).padStart(5)} min  ${String(r.turns.length).padStart(3)} turns  core ${r.coreAsked}  fallbacks ${r.brainFallbacks}  ${
          failed.length ? `FAIL: ${failed.join("; ")}` : "all checks pass"
        }  (${Math.round(r.realMs / 1000)} s real)${r.error ? `  STOPPED EARLY: ${r.error}` : ""}`,
      );
    }

    writeSummary(dir, results, `brain ${models.brain ?? models.chat}, candidate ${models.candidate}`);
  });
});
