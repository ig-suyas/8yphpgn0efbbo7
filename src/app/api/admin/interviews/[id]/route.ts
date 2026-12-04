import { productionAdminDeps } from "@/server/admin/deps";
import { ADMIN_LIMITS, adminRoute, notFoundProblem } from "@/server/admin/guard";
import { DeleteBodySchema, InterviewIdParam, MAX_ADMIN_BODY_BYTES } from "@/server/admin/query";
import { deleteCandidate, viewCandidate } from "@/server/admin/service";
import { readJson } from "@/server/http";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, { params }: Ctx) {
  return adminRoute(req, "admin_detail", ADMIN_LIMITS.read, async (admin) => {
    const id = InterviewIdParam.safeParse((await params).id);
    if (!id.success) return notFoundProblem();
    return (await viewCandidate(productionAdminDeps(), admin, id.data)) ?? notFoundProblem();
  });
}

/** Hard-delete the candidate's interview data. Body: { confirmEmail } (must match the candidate). */
export async function DELETE(req: Request, { params }: Ctx) {
  return adminRoute(req, "admin_delete", ADMIN_LIMITS.write, async (admin) => {
    const id = InterviewIdParam.safeParse((await params).id);
    if (!id.success) return notFoundProblem();
    const body = await readJson(req, DeleteBodySchema, MAX_ADMIN_BODY_BYTES);
    return deleteCandidate(productionAdminDeps(), admin, id.data, body.confirmEmail);
  });
}
