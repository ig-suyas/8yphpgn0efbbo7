import { productionAdminDeps } from "@/server/admin/deps";
import { ADMIN_LIMITERS, adminRoute, notFoundProblem } from "@/server/admin/guard";
import { InterviewIdParam, MAX_ADMIN_BODY_BYTES, OverrideBodySchema } from "@/server/admin/query";
import { overrideCriterion } from "@/server/admin/service";
import { readJson } from "@/server/http";

/** Human override of one criterion score. The original score is kept. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return adminRoute(req, "admin_override", ADMIN_LIMITERS.write, async (admin) => {
    const id = InterviewIdParam.safeParse((await params).id);
    if (!id.success) return notFoundProblem();
    const body = await readJson(req, OverrideBodySchema, MAX_ADMIN_BODY_BYTES);
    return overrideCriterion(productionAdminDeps(), admin, id.data, body);
  });
}
