// Failures that usually pass on their own: the model provider rate limiting or failing, and a lost or
// refused database connection. They are answered with a calm, retryable 503 instead of a 500, so the
// browser waits a moment and sends the same request again (answers are idempotent).

const NETWORK_AND_DB_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EPIPE",
  // postgres-js
  "CONNECT_TIMEOUT",
  "CONNECTION_CLOSED",
  "CONNECTION_ENDED",
  "CONNECTION_DESTROYED",
  // Postgres: connection failures, shutting down, too many connections.
  "08000",
  "08001",
  "08003",
  "08006",
  "53300",
  "53400",
  "57P01",
  "57P02",
  "57P03",
]);

const RETRYABLE_HTTP = new Set([408, 429, 500, 502, 503, 504]);

export function isTransient(e: unknown): boolean {
  if (!(e instanceof Error)) return false;
  const x = e as Error & { kind?: string; status?: number; code?: string; cause?: { code?: string } };
  if (x.name === "LlmError") {
    return x.kind === "rate_limited" || x.kind === "timeout" || x.kind === "network" || (x.kind === "http" && RETRYABLE_HTTP.has(x.status ?? 0));
  }
  return NETWORK_AND_DB_CODES.has(x.code ?? "") || NETWORK_AND_DB_CODES.has(x.cause?.code ?? "");
}
