// Problem-details (RFC 9457) errors and safe JSON body parsing for route handlers.
import { z } from "zod";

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
): Response {
  const body: Record<string, unknown> = { type: "about:blank", title, status, code };
  if (detail) body.detail = detail;
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/problem+json", "Cache-Control": "no-store", ...headers },
  });
}

/** Turn any thrown value into a problem response. Unknown errors are logged without details and return 500. */
export function errorResponse(e: unknown, where: string): Response {
  if (e instanceof HttpError) return problem(e.status, e.code, e.title, e.detail, e.headers);
  const name = e instanceof Error ? e.name : typeof e;
  console.error(`[${where}] unexpected error: ${name}`);
  return problem(500, "internal_error", "Something went wrong on our side.", "Please try again in a moment.");
}

export function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

/** Read a JSON body with a byte limit and validate it with zod. */
export async function readJson<S extends z.ZodType>(req: Request, schema: S, maxBytes: number): Promise<z.infer<S>> {
  const type = req.headers.get("content-type") ?? "";
  if (!type.toLowerCase().startsWith("application/json")) {
    throw new HttpError(415, "unsupported_media_type", "Send the request body as JSON.");
  }
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > maxBytes) throw new HttpError(413, "payload_too_large", "The request is too large.");
  const text = await req.text();
  if (new TextEncoder().encode(text).length > maxBytes) {
    throw new HttpError(413, "payload_too_large", "The request is too large.");
  }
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

/** Postgres unique violation, whether thrown directly or wrapped by Drizzle. */
export function isUniqueViolation(e: unknown): boolean {
  const code = (e as { code?: string })?.code ?? (e as { cause?: { code?: string } })?.cause?.code;
  return code === "23505";
}
