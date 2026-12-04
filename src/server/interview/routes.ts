// Shared wiring for the interview route handlers: session, rate limit, deps, errors.
import { unstable_rethrow } from "next/navigation";
import { after } from "next/server";
import { requireUser } from "@/server/auth/session";
import type { AppSessionUser } from "@/server/auth/config";
import { DrizzleInterviewRepo } from "@/server/db/repo";
import { errorResponse, json, parseOr422 } from "@/server/http";
import { getLlm } from "@/server/llm";
import { clientIp, enforceRateLimit, type RateRule } from "@/server/rate-limit";
import { assertCapacity, flushUsage } from "@/server/usage";
import { timingFromEnv } from "./flow";
import { InterviewIdSchema } from "./public";
import { retryPendingReports, type ServiceDeps } from "./service";
import { replyResponse, wantsStream, type SentenceSink } from "./stream";

export function productionDeps(): ServiceDeps {
  return { repo: new DrizzleInterviewRepo(), llm: getLlm, timing: timingFromEnv(), assertCapacity: () => assertCapacity() };
}

/**
 * Run a candidate route: require a session, rate-limit by user and IP, call the handler, and after
 * the response is sent retry any score left pending by an earlier request.
 */
export async function candidateRoute(
  req: Request,
  where: string,
  limit: RateRule,
  handler: (deps: ServiceDeps, user: AppSessionUser) => Promise<unknown>,
): Promise<Response> {
  try {
    const user = await requireUser();
    await enforceRateLimit(limit, { user: user.id, ip: clientIp(req.headers) }, where);
    const deps = productionDeps();
    let handled = false;
    // Registered before the handler so its LLM usage is saved even when it fails.
    after(async () => {
      if (handled) await retryPendingReports(deps, user.id);
      await flushUsage();
    });
    const result = await handler(deps, user);
    handled = true;
    return json(result);
  } catch (e) {
    unstable_rethrow(e); // let Next handle its own control-flow errors (e.g. during prerendering)
    return errorResponse(e, where);
  }
}

/**
 * Run an answer route: like candidateRoute, plus a streamed reply when the client asks for NDJSON
 * (sentences as soon as they are ready) and deferred work (scoring, memory notes, planning) that runs
 * after the response has finished. `limit` null: the handler enforces its own (it depends on the body).
 */
export async function candidateAnswerRoute(
  req: Request,
  where: string,
  limit: RateRule | null,
  handler: (deps: ServiceDeps, user: AppSessionUser, onSentence: SentenceSink) => Promise<unknown>,
): Promise<Response> {
  let user: AppSessionUser;
  try {
    user = await requireUser();
    if (limit) await enforceRateLimit(limit, { user: user.id, ip: clientIp(req.headers) }, where);
  } catch (e) {
    unstable_rethrow(e);
    return errorResponse(e, where);
  }
  const tasks: (() => Promise<void>)[] = [];
  const deps: ServiceDeps = { ...productionDeps(), defer: (task) => void tasks.push(task) };
  // Registered now (inside the request); runs once the response, streamed or not, has finished.
  after(async () => {
    for (const task of tasks) await task().catch(() => console.error(`[${where}] deferred task failed`));
    await retryPendingReports(deps, user.id);
    await flushUsage();
  });
  try {
    return await replyResponse((onSentence) => handler(deps, user, onSentence), wantsStream(req), where);
  } catch (e) {
    unstable_rethrow(e);
    return errorResponse(e, where);
  }
}

export function parseInterviewId(id: string): string {
  return parseOr422(InterviewIdSchema, id);
}
