// Auth.js routes. Starting a sign-in and returning from the provider are rate limited by IP.
import type { NextRequest } from "next/server";
import { handlers } from "@/server/auth";
import { errorResponse } from "@/server/http";
import { LIMITS, clientIp, enforceRateLimit } from "@/server/rate-limit";
import { withRequestId } from "@/server/request-context";

const SIGN_IN_PATH = /^\/api\/auth\/(signin|callback)(\/|$)/;

async function limited(req: NextRequest, next: (req: NextRequest) => Promise<Response>): Promise<Response> {
  if (SIGN_IN_PATH.test(new URL(req.url).pathname)) {
    try {
      await enforceRateLimit(LIMITS.signIn, { ip: clientIp(req.headers) });
    } catch (e) {
      return withRequestId(req, () => errorResponse(e, "auth"));
    }
  }
  return next(req);
}

export const GET = (req: NextRequest) => limited(req, handlers.GET);
export const POST = (req: NextRequest) => limited(req, handlers.POST);
