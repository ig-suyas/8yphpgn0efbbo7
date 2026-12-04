import { databaseReachable } from "@/server/health";
import { currentRequestId, withRequestId } from "@/server/request-context";

/** Public: for an uptime monitor. No versions, names or reasons. */
export async function GET(req: Request) {
  return withRequestId(req, async () => {
    const ok = await databaseReachable();
    return new Response(JSON.stringify({ status: ok ? "ok" : "unavailable", database: ok ? "ok" : "unreachable" }), {
      status: ok ? 200 : 503,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Request-Id": currentRequestId(), ...(ok ? {} : { "Retry-After": "10" }) },
    });
  });
}
