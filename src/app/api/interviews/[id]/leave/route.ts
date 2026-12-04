// POST /api/interviews/:id/leave: the candidate left the call (after a confirm). The interview is
// marked abandoned; the response is the calm end screen. Idempotent.
import { candidateRoute, parseInterviewId } from "@/server/interview/routes";
import { leaveInterview } from "@/server/interview/service";
import { LIMITERS } from "@/server/rate-limit";

export async function POST(_req: Request, ctx: RouteContext<"/api/interviews/[id]/leave">) {
  return candidateRoute("interviews.leave", LIMITERS.leave, async (deps, user) => {
    const id = parseInterviewId((await ctx.params).id);
    return leaveInterview(deps, user.id, id);
  });
}
