import { productionAdminDeps } from "@/server/admin/deps";
import { ADMIN_LIMITS, adminRoute, notFoundProblem } from "@/server/admin/guard";
import { UserIdParam } from "@/server/admin/query";
import { exportCandidateData } from "@/server/admin/service";

type Ctx = { params: Promise<{ userId: string }> };

/** Everything stored about one candidate, as a JSON download. Audited. */
export async function GET(req: Request, { params }: Ctx) {
  return adminRoute(req, "admin_export_candidate", ADMIN_LIMITS.export, async (admin) => {
    const id = UserIdParam.safeParse((await params).userId);
    if (!id.success) return notFoundProblem();
    const data = await exportCandidateData(productionAdminDeps(), admin, id.data);
    return new Response(JSON.stringify(data, null, 2), {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="candidate-${id.data}.json"`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  });
}
