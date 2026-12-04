// One id per request: returned with every error and written in server log lines, so a report from a
// visitor can be matched to what happened.
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";

const store = new AsyncLocalStorage<{ requestId: string }>();

/** Ids a platform or proxy may hand us; anything else is replaced. */
const SAFE_ID = /^[A-Za-z0-9_.:-]{8,100}$/;

export function requestIdFrom(headers: { get(name: string): string | null }): string {
  const given = headers.get("x-vercel-id") ?? headers.get("x-request-id");
  return given && SAFE_ID.test(given) ? given : randomUUID();
}

/** Run a route handler with its request id available to errors and logs. */
export function withRequestId<T>(req: Request, fn: () => T): T {
  return store.run({ requestId: requestIdFrom(req.headers) }, fn);
}

/** Carry the current request id into work that runs after the response (next/server's after). */
export function sameRequest<R>(fn: () => R): () => R {
  const context = store.getStore();
  return context ? () => store.run(context, fn) : fn;
}

export const currentRequestId = (): string => store.getStore()?.requestId ?? randomUUID();

/** The id of the request being handled, or undefined outside one (log lines). */
export const peekRequestId = (): string | undefined => store.getStore()?.requestId;
