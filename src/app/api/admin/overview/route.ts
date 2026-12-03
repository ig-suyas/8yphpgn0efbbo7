import { productionAdminDeps } from "@/server/admin/deps";
import { ADMIN_LIMITERS, adminRoute } from "@/server/admin/guard";
import { parseOverviewQuery } from "@/server/admin/query";
import { getOverview } from "@/server/admin/service";

export async function GET(req: Request) {
  return adminRoute(req, "admin_overview", ADMIN_LIMITERS.read, async () => {
    const { range, includeSample } = parseOverviewQuery(new URL(req.url).searchParams);
    return getOverview(productionAdminDeps(), range, includeSample);
  });
}
