// Problem-details (RFC 9457) errors and safe JSON body parsing for route handlers.
import { z } from "zod";
import { describeError, logEvent } from "./log";
import { currentRequestId } from "./request-context";
import { isTransient } from "./transient";

export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly title: string;
  readonly detail?: string;
  readonly headers?: Record<string, string>;

  constructor(status: number, code: string, title: string, detail?: string, headers?: Record<string, string>) {
    super(title);
    this.name = "HttpError";
    this.status = status;
    this.code = code;
    this.title = title;
    this.detail = detail;
    this.headers = headers;
  }
}

export function problem(
  status: number,
  code: string,
  title: string,
  detail?: string,
  headers: Record<string, string> = {},
  requestId: string = currentRequestId(),
): Response {
  const body: Record<string, unknown> = { type: "about:blank", title, status, code };
  if (detail) body.detail = detail;
  body.requestId = requestId;
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/problem+json", "Cache-Control": "no-store", "X-Request-Id": requestId, ...headers },
  });
}

/** Seconds the browser is asked to wait after a passing failure. */
export const RETRY_AFTER_SECONDS = 3;

/**
 * What the caller is told about any thrown value, logging server-side failures (kind only, never the
 * message). Our own errors pass through; passing failures (provider, database connection) become a
 * retryable 503; everything else is a 500 without details.
 */
export function publicError(e: unknown, where: string, requestId: string): HttpError {
  if (e instanceof HttpError) {
    if (e.status >= 500) logEvent("warn", where, "request failed", { status: e.status, code: e.code, requestId });
    return e;
  }
  if (isTransient(e)) {
    logEvent("warn", where, "request failed", { status: 503, code: "one_moment", error: describeError(e), requestId });
    return new HttpError(503, "one_moment", "One moment, please.", "We are having trouble reaching one of our services. Please try again in a few seconds.", {
      "Retry-After": String(RETRY_AFTER_SECONDS),
    });
  }
  logEvent("error", where, "unexpected error", { error: describeError(e), requestId });
  return new HttpError(500, "internal_error", "Something went wrong on our side.", "Please try again in a moment.");
}

/** Turn any thrown value into a problem response. */
export function errorResponse(e: unknown, where: string): Response {
  const requestId = currentRequestId();
  const out = publicError(e, where, requestId);
  return problem(out.status, out.code, out.title, out.detail, out.headers, requestId);
}

export function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

/** Read a request body with a hard byte cap, also when Content-Length is missing or wrong. */
export async function readBytes(req: Request, max: number, tooLarge: () => HttpError): Promise<ArrayBuffer> {
  if (Number(req.headers.get("content-length") ?? "0") > max) throw tooLarge();
  if (!req.body) return new ArrayBuffer(0);
  const reader = req.body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      throw tooLarge();
    }
    parts.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out.buffer;
}

/** Read a JSON body with a byte limit and validate it with zod. */
export async function readJson<S extends z.ZodType>(req: Request, schema: S, maxBytes: number): Promise<z.infer<S>> {
  const type = req.headers.get("content-type") ?? "";
  if (!type.toLowerCase().startsWith("application/json")) {
    throw new HttpError(415, "unsupported_media_type", "Send the request body as JSON.");
  }
  const tooLarge = () => new HttpError(413, "payload_too_large", "The request is too large.");
  const text = new TextDecoder().decode(await readBytes(req, maxBytes, tooLarge));
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new HttpError(400, "invalid_json", "The request body is not valid JSON.");
  }
  return parseOr422(schema, data);
}

export function parseOr422<S extends z.ZodType>(schema: S, data: unknown): z.infer<S> {
  const result = schema.safeParse(data);
  if (!result.success) {
    const fields = [...new Set(result.error.issues.map((i) => i.path.join(".") || "(body)"))].slice(0, 5).join(", ");
    throw new HttpError(422, "invalid_input", "Some fields are missing or invalid.", `Check: ${fields}.`);
  }
  return result.data;
}

const pgCode = (e: unknown) => (e as { code?: string })?.code ?? (e as { cause?: { code?: string } })?.cause?.code;

/** Postgres unique violation, whether thrown directly or wrapped by Drizzle. */
export function isUniqueViolation(e: unknown): boolean {
  return pgCode(e) === "23505";
}

/** Postgres foreign key violation: the row referred to is gone. */
export function isForeignKeyViolation(e: unknown): boolean {
  return pgCode(e) === "23503";
}
