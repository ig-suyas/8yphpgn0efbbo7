// GET /api/interviews/current: the user's in-progress or paused interview, at the current question.
import { candidateRoute } from "@/server/interview/routes";
import { getCurrentInterview } from "@/server/interview/service";
import { LIMITERS } from "@/server/rate-limit";

export async function GET() {
  return candidateRoute("interviews.current", LIMITERS.general, (deps, user) => getCurrentInterview(deps, user.id));
}
