// POST /api/interviews/:id/answer: save an answer (idempotent), return only the interviewer's message
// and progress. With `Accept: application/x-ndjson` the reply streams sentence by sentence.
import { readJson } from "@/server/http";
import { AnswerBodySchema, MAX_ANSWER_BYTES } from "@/server/interview/public";
import { candidateAnswerRoute, parseInterviewId } from "@/server/interview/routes";
import { submitAnswer } from "@/server/interview/service";
import { LIMITS } from "@/server/rate-limit";

// Model calls, their retries and the scoring in after() share this limit (300 s: the Vercel Hobby maximum).
export const maxDuration = 300;

export async function POST(req: Request, ctx: RouteContext<"/api/interviews/[id]/answer">) {
  return candidateAnswerRoute(req, "interviews.answer", LIMITS.answer, async (deps, user, onSentence) => {
    const id = parseInterviewId((await ctx.params).id);
    const body = await readJson(req, AnswerBodySchema, MAX_ANSWER_BYTES);
    return submitAnswer(deps, user.id, id, body, { onSentence, inputMode: "text" });
  });
}
