// POST /api/interviews/:id/leave: the candidate left the call (after a confirm). The interview is
// marked abandoned; the response is the calm end screen. Idempotent.
import { candidateRoute, parseInterviewId } from "@/server/interview/routes";
import { leaveInterview } from "@/server/interview/service";
import { LIMITS } from "@/server/rate-limit";

// Model calls, their retries and the scoring in after() share this limit (300 s: the Vercel Hobby maximum).
export const maxDuration = 300;

export async function POST(req: Request, ctx: RouteContext<"/api/interviews/[id]/leave">) {
  return candidateRoute(req, "interviews.leave", LIMITS.leave, async (deps, user) => {
    const id = parseInterviewId((await ctx.params).id);
    return leaveInterview(deps, user.id, id);
  });
}
