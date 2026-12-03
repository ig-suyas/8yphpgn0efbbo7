// GET /api/interviews/current: the user's in-progress interview at the current question (a refresh resumes).
// Also the keep-alive while typing. An interview idle past INACTIVITY_LIMIT_MINUTES is ended here.
import { candidateRoute } from "@/server/interview/routes";
import { getCurrentInterview } from "@/server/interview/service";
import { LIMITERS } from "@/server/rate-limit";

export async function GET() {
  return candidateRoute("interviews.current", LIMITERS.general, (deps, user) => getCurrentInterview(deps, user.id));
}
