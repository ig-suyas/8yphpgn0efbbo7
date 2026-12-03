import { productionAdminDeps } from "@/server/admin/deps";
import { ADMIN_LIMITERS, adminRoute } from "@/server/admin/guard";
import { parseListQuery } from "@/server/admin/query";
import { exportCandidatesCsv } from "@/server/admin/service";

/** CSV of the filtered candidates (all pages, capped). Writes an audit row. */
export async function GET(req: Request) {
  return adminRoute(req, "admin_export", ADMIN_LIMITERS.export, async (admin) => {
    const { csv } = await exportCandidatesCsv(productionAdminDeps(), admin, parseListQuery(new URL(req.url).searchParams));
    const day = new Date().toISOString().slice(0, 10);
    return new Response(csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="candidates-${day}.csv"`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  });
}
