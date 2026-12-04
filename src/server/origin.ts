// Same-origin check for requests that change something (and for admin reads).

/** Blocks cross-site requests; anything but GET and HEAD must carry a matching Origin header. */
export function isSameOrigin(req: Request): boolean {
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return false;
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  const origin = req.headers.get("origin");
  const write = req.method !== "GET" && req.method !== "HEAD";
  if (!origin) return !write;
  if (!host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}
