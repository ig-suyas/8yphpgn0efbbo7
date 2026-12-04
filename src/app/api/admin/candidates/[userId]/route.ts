import { productionAdminDeps } from "@/server/admin/deps";
import { ADMIN_LIMITS, adminRoute, notFoundProblem } from "@/server/admin/guard";
import { DeleteBodySchema, MAX_ADMIN_BODY_BYTES, UserIdParam } from "@/server/admin/query";
import { deleteCandidateData } from "@/server/admin/service";
import { readJson } from "@/server/http";

type Ctx = { params: Promise<{ userId: string }> };

/** Delete everything stored about one candidate. Body: { confirmEmail } (must match). Audited. */
export async function DELETE(req: Request, { params }: Ctx) {
  return adminRoute(req, "admin_delete_candidate", ADMIN_LIMITS.write, async (admin) => {
    const id = UserIdParam.safeParse((await params).userId);
    if (!id.success) return notFoundProblem();
    const body = await readJson(req, DeleteBodySchema, MAX_ADMIN_BODY_BYTES);
    return deleteCandidateData(productionAdminDeps(), admin, id.data, body.confirmEmail);
  });
}
