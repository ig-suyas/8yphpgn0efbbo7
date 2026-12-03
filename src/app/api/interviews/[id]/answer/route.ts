// POST /api/interviews/:id/answer: save an answer (idempotent), return only the interviewer's message and progress.
import { readJson } from "@/server/http";
import { AnswerBodySchema, MAX_ANSWER_BYTES } from "@/server/interview/public";
import { candidateRoute, parseInterviewId } from "@/server/interview/routes";
import { submitAnswer } from "@/server/interview/service";
import { LIMITERS } from "@/server/rate-limit";

export async function POST(req: Request, ctx: RouteContext<"/api/interviews/[id]/answer">) {
  return candidateRoute("interviews.answer", LIMITERS.answer, async (deps, user) => {
    const id = parseInterviewId((await ctx.params).id);
    const body = await readJson(req, AnswerBodySchema, MAX_ANSWER_BYTES);
    return submitAnswer(deps, user.id, id, body);
  });
}
