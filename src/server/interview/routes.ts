// Shared wiring for the interview route handlers: session, rate limit, deps, errors.
import { unstable_rethrow } from "next/navigation";
import { after } from "next/server";
import { requireUser } from "@/server/auth/session";
import type { AppSessionUser } from "@/server/auth/config";
import { DrizzleInterviewRepo } from "@/server/db/repo";
import { errorResponse, json, parseOr422 } from "@/server/http";
import { getLlm } from "@/server/llm";
import { enforceRateLimit, type RateLimiter } from "@/server/rate-limit";
import { timingFromEnv } from "./flow";
import { InterviewIdSchema } from "./public";
import { retryPendingReports, type ServiceDeps } from "./service";

export function productionDeps(): ServiceDeps {
  return { repo: new DrizzleInterviewRepo(), llm: getLlm, timing: timingFromEnv() };
}

/**
 * Run a candidate route: require a session, rate-limit per user, call the handler, and after the
 * response is sent retry any score left pending by an earlier request.
 */
export async function candidateRoute(
  where: string,
  limiter: RateLimiter,
  handler: (deps: ServiceDeps, user: AppSessionUser) => Promise<unknown>,
): Promise<Response> {
  try {
    const user = await requireUser();
    enforceRateLimit(limiter, `${where}:${user.id}`);
    const deps = productionDeps();
    const result = await handler(deps, user);
    after(() => retryPendingReports(deps, user.id));
    return json(result);
  } catch (e) {
    unstable_rethrow(e); // let Next handle its own control-flow errors (e.g. during prerendering)
    return errorResponse(e, where);
  }
}

export function parseInterviewId(id: string): string {
  return parseOr422(InterviewIdSchema, id);
}
