// GET /api/interviews/current: the user's in-progress interview at the current question (a refresh resumes).
// Also the keep-alive while typing. An interview idle past INACTIVITY_LIMIT_MINUTES is ended here.
import { candidateRoute } from "@/server/interview/routes";
import { getCurrentInterview } from "@/server/interview/service";
import { LIMITS } from "@/server/rate-limit";

// Model calls, their retries and the scoring in after() share this limit (300 s: the Vercel Hobby maximum).
export const maxDuration = 300;

export async function GET(req: Request) {
  return candidateRoute(req, "interviews.current", LIMITS.general, (deps, user) => getCurrentInterview(deps, user.id));
}
