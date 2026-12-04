// The only place server code writes logs: one JSON line per event, with the request id. Messages are
// fixed text written by us; answers, transcripts, resumes, emails and tokens are never passed in.
//
// Two safety nets for lines we did not write (the framework printing an unhandled error, a library):
// `guardConsole()` (installed at startup) rewrites everything that reaches the console, and errors that
// can quote data (database parameters, provider replies, parsers) lose their message entirely.
import { inspect } from "node:util";
import { peekRequestId } from "./request-context";

export type LogLevel = "info" | "warn" | "error";
export type LogFields = Record<string, string | number | boolean | null | undefined>;

const PATTERNS: [RegExp, string][] = [
  // Query parameters as database errors print them: everything after the label.
  [/\bparams:[\s\S]*/gi, "params: [removed]"],
  [/postgres(?:ql)?:\/\/[^\s"'`]+/gi, "[database-url]"],
  [/\beyJ[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]*){2,4}/g, "[token]"],
  [/\b(?:gsk_|GOCSPX-|sk-|sb_secret_)[A-Za-z0-9_-]{8,}/g, "[token]"],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer [token]"],
  [/\b((?:authjs|__Secure-authjs|__Host-authjs)\.[a-z-]+)=[^;\s"']+/gi, "$1=[token]"],
  [/[A-Za-z0-9._%+-]+(?:@|%40)[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[email]"],
];

export function redact(text: string): string {
  return PATTERNS.reduce((out, [re, to]) => out.replace(re, to), text);
}

const DATA_ERRORS = /Drizzle|Postgres|LlmError|SttError|SyntaxError|ZodError/i;

/** Errors whose message can quote data: queries and their parameters, provider replies, parsed input. */
function carriesData(e: Error): boolean {
  return "query" in e || "params" in e || "parameters" in e || DATA_ERRORS.test(`${e.name} ${e.constructor?.name}`) || /^Failed query/i.test(e.message);
}

const SAFE_TAG = /^[A-Za-z0-9_.-]{1,40}$/;
const tag = (v: unknown) => (typeof v === "string" && SAFE_TAG.test(v) ? v : undefined);

/** What kind of failure, never its message: name, kind, status and code, plus the cause's code. */
export function describeError(e: unknown): string {
  if (!(e instanceof Error)) return typeof e;
  const x = e as Error & { kind?: unknown; code?: unknown; status?: unknown; cause?: unknown };
  const cause = x.cause as { code?: unknown } | undefined;
  return [tag(e.name) ?? "Error", tag(x.kind), typeof x.status === "number" ? String(x.status) : undefined, tag(x.code) ?? tag(cause?.code)]
    .filter(Boolean)
    .join(":");
}

const frames = (e: Error) =>
  (e.stack ?? "")
    .split("\n")
    .filter((l) => /^\s+at\s/.test(l))
    .slice(0, 8)
    .join("\n");

function safeValue(v: unknown): unknown {
  if (typeof v === "string") return redact(v);
  if (v === null || (typeof v !== "object" && typeof v !== "function")) return v;
  if (v instanceof Error) {
    const head = carriesData(v) ? describeError(v) : `${v.name}: ${redact(v.message)}`;
    const digest = tag(String((v as { digest?: unknown }).digest ?? ""));
    return [digest ? `${head} (digest ${digest})` : head, frames(v)].filter(Boolean).join("\n");
  }
  return redact(inspect(v, { depth: 3, breakLength: 120 }));
}

const GUARDED = Symbol.for("app.console.guarded");

/** Rewrite everything written to the console. Installed once per server instance. */
export function guardConsole(target: Console = console): void {
  const t = target as Console & { [GUARDED]?: boolean };
  if (t[GUARDED]) return;
  t[GUARDED] = true;
  for (const method of ["log", "info", "warn", "error", "debug", "trace"] as const) {
    const write = t[method].bind(t);
    t[method] = (...args: unknown[]) => write(...args.map(safeValue));
  }
}

/** One structured line. `message` is fixed text; `fields` carry ids, counts and error kinds only. */
export function logEvent(level: LogLevel, where: string, message: string, fields: LogFields = {}): void {
  const line: Record<string, unknown> = { level, where, message: redact(message), requestId: peekRequestId() };
  for (const [k, v] of Object.entries(fields)) line[k] = typeof v === "string" ? redact(v) : v;
  console[level](JSON.stringify(line));
}
