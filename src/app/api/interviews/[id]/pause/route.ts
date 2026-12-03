// POST /api/interviews/:id/pause
import { candidateRoute, parseInterviewId } from "@/server/interview/routes";
import { pauseInterview } from "@/server/interview/service";
import { LIMITERS } from "@/server/rate-limit";

export async function POST(_req: Request, ctx: RouteContext<"/api/interviews/[id]/pause">) {
  return candidateRoute("interviews.pause", LIMITERS.general, async (deps, user) =>
    pauseInterview(deps, user.id, parseInterviewId((await ctx.params).id)),
  );
}
