// POST /api/interviews: start an interview (trackId, level, optional resume text).
import { readJson } from "@/server/http";
import { MAX_START_BYTES, StartBodySchema } from "@/server/interview/public";
import { candidateRoute } from "@/server/interview/routes";
import { startInterview } from "@/server/interview/service";
import { LIMITS } from "@/server/rate-limit";

// Model calls, their retries and the scoring in after() share this limit (300 s: the Vercel Hobby maximum).
export const maxDuration = 300;

export async function POST(req: Request) {
  return candidateRoute(req, "interviews.start", LIMITS.start, async (deps, user) => {
    const body = await readJson(req, StartBodySchema, MAX_START_BYTES);
    return startInterview(deps, user.id, body);
  });
}
