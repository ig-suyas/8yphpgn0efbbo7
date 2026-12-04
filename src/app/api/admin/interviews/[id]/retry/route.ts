import { after } from "next/server";
import { productionAdminDeps } from "@/server/admin/deps";
import { ADMIN_LIMITS, adminRoute, notFoundProblem } from "@/server/admin/guard";
import { InterviewIdParam, MAX_ADMIN_BODY_BYTES, RetryBodySchema } from "@/server/admin/query";
import { retryScoring } from "@/server/admin/service";
import { readJson } from "@/server/http";
import { flushUsage } from "@/server/usage";

// Model calls, their retries and the scoring in after() share this limit (300 s: the Vercel Hobby maximum).
export const maxDuration = 300;

/** Manual scoring retry for a question that is pending_retry or failed. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return adminRoute(req, "admin_retry", ADMIN_LIMITS.write, async (admin) => {
    const id = InterviewIdParam.safeParse((await params).id);
    if (!id.success) return notFoundProblem();
    const body = await readJson(req, RetryBodySchema, MAX_ADMIN_BODY_BYTES);
    after(() => flushUsage()); // the retry calls the scoring model
    return retryScoring(productionAdminDeps(), admin, id.data, body.questionId);
  });
}
