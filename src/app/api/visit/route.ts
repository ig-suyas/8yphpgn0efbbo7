// POST /api/visit: log an anonymous page visit. Public (no session needed).
import { randomUUID } from "node:crypto";
import { unstable_rethrow } from "next/navigation";
import { NextResponse, type NextRequest } from "next/server";
import { insertVisit } from "@/server/db/repo";
import { HttpError, errorResponse, readJson } from "@/server/http";
import { isSameOrigin } from "@/server/origin";
import { LIMITS, clientIp, enforceRateLimit } from "@/server/rate-limit";
import { withRequestId } from "@/server/request-context";
import { ANON_COOKIE, MAX_VISIT_BYTES, VisitBodySchema, cleanPath, cleanReferrer, isAnonId } from "@/server/visits";

export async function POST(req: NextRequest) {
  return withRequestId(req, () => logVisit(req));
}

async function logVisit(req: NextRequest) {
  try {
    if (!isSameOrigin(req)) throw new HttpError(403, "cross_origin", "This request must come from the site itself.");
    const existing = req.cookies.get(ANON_COOKIE)?.value;
    const anonId = isAnonId(existing) ? existing : randomUUID();
    await enforceRateLimit(LIMITS.visitGlobal, { user: "all" });
    await enforceRateLimit(LIMITS.visit, { user: anonId, ip: clientIp(req.headers) });

    const body = await readJson(req, VisitBodySchema, MAX_VISIT_BYTES);
    const path = cleanPath(body.path);
    if (!path) throw new HttpError(422, "invalid_input", "Some fields are missing or invalid.", "Check: path.");
    await insertVisit({ anonId, path, referrer: cleanReferrer(body.referrer) });

    const res = new NextResponse(null, { status: 204, headers: { "Cache-Control": "no-store" } });
    if (anonId !== existing) {
      res.cookies.set(ANON_COOKIE, anonId, {
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        path: "/",
        maxAge: 365 * 24 * 60 * 60,
      });
    }
    return res;
  } catch (e) {
    unstable_rethrow(e);
    return errorResponse(e, "visit");
  }
}
