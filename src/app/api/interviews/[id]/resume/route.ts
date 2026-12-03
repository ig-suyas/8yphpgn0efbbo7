// POST /api/interviews/:id/resume
import { candidateRoute, parseInterviewId } from "@/server/interview/routes";
import { resumeInterview } from "@/server/interview/service";
import { LIMITERS } from "@/server/rate-limit";

export async function POST(_req: Request, ctx: RouteContext<"/api/interviews/[id]/resume">) {
  return candidateRoute("interviews.resume", LIMITERS.general, async (deps, user) =>
    resumeInterview(deps, user.id, parseInterviewId((await ctx.params).id)),
  );
}
