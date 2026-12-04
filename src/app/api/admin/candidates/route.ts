import { productionAdminDeps } from "@/server/admin/deps";
import { ADMIN_LIMITS, adminRoute } from "@/server/admin/guard";
import { parseListQuery } from "@/server/admin/query";
import { listCandidates } from "@/server/admin/service";

export async function GET(req: Request) {
  return adminRoute(req, "admin_candidates", ADMIN_LIMITS.read, async () =>
    listCandidates(productionAdminDeps(), parseListQuery(new URL(req.url).searchParams)),
  );
}
