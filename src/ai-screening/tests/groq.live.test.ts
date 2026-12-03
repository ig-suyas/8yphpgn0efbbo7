// Live check against Groq. Run with `npm run test:live` only; excluded from `npm test`.
// Reads .env.local. Never prints the key. Fake question and fake answer only.
import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createGroqClient } from "../llm/groq";
import { scoreQuestion } from "../scorer";
import { computeQuestionScore } from "../scoring";
import { QuestionReportSchema } from "../types";
import { ANSWER, question, turns } from "./fixtures";

if (existsSync(".env.local")) process.loadEnvFile(".env.local");
const { GROQ_API_KEY, GROQ_BASE_URL, GROQ_MODEL_SCORE, GROQ_MODEL_CHAT } = process.env;
const configured = Boolean(GROQ_API_KEY?.trim() && GROQ_BASE_URL && GROQ_MODEL_SCORE);

describe.skipIf(!configured)("live: Groq scorer", () => {
  it("scores one fake answer and returns a valid QuestionReport", async () => {
    const llm = createGroqClient({
      baseUrl: GROQ_BASE_URL!,
      apiKey: GROQ_API_KEY!,
      models: { chat: GROQ_MODEL_CHAT ?? GROQ_MODEL_SCORE!, score: GROQ_MODEL_SCORE! },
      reasoningEffort: "low",
    });

    const { report, usage, calls } = await scoreQuestion({
      llm,
      model: llm.models.score,
      question,
      transcript: turns(["interviewer", question.text], ["candidate", ANSWER]),
    });

    expect(QuestionReportSchema.safeParse(report).success).toBe(true);
    expect(report.criteria.map((c) => c.criterion)).toEqual(question.rubric.map((r) => r.criterion));
    const score = computeQuestionScore(question.id, question.rubric, report.criteria);

    console.log(JSON.stringify({ report, score: { percent: score.percent, weightedAverage: score.weightedAverage }, usage, calls }, null, 2));
  });
});
