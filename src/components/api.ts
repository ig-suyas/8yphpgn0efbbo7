// Tiny client-side fetch helper for the candidate pages.

export interface CandidateTurn {
  interviewId: string;
  status: "in_progress" | "completed" | "abandoned";
  message: string;
  /** current is 0 during the intro. */
  progress: { current: number; total: number };
  done: boolean;
}

/** Advisory integrity data sent with each answer (mirrors RawSignalsSchema in src/lib/integrity.ts). */
export interface AnswerSignals {
  answerMs: number;
  focusLostCount: number;
  focusLostMs: number;
  focusEvents: { kind: "hidden" | "blur"; at: number; ms: number }[];
  pasteCount: number;
  pastedChars: number;
  typedChars: number;
}

export interface Problem {
  title: string;
  detail?: string;
  code?: string;
  status: number;
}

export type ApiResult<T> = { ok: true; data: T } | { ok: false; problem: Problem };

/** True when the session is gone and the page should go to /sign-in. */
export function needsSignIn(r: ApiResult<unknown>): boolean {
  return !r.ok && (r.problem.status === 401 || r.problem.code === "consent_required");
}

export async function api<T>(path: string, init?: { method?: string; body?: unknown }): Promise<ApiResult<T>> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: init?.method ?? "GET",
      headers: init?.body !== undefined ? { "Content-Type": "application/json" } : undefined,
      body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
      cache: "no-store",
    });
  } catch {
    return { ok: false, problem: { status: 0, code: "network", title: "We couldn't reach the server." } };
  }
  return toResult<T>(res);
}

/** POST multipart form data (voice answers). The browser sets the boundary header. */
export async function apiForm<T>(path: string, form: FormData): Promise<ApiResult<T>> {
  let res: Response;
  try {
    res = await fetch(path, { method: "POST", body: form, cache: "no-store" });
  } catch {
    return { ok: false, problem: { status: 0, code: "network", title: "We couldn't reach the server." } };
  }
  return toResult<T>(res);
}

const NDJSON = "application/x-ndjson";

/** A streamed reply: `spoke` is true once any sentence arrived (then the request must not be retried blindly). */
export type StreamResult<T> = ApiResult<T> & { spoke: boolean };

/**
 * POST and read a streamed interviewer reply (NDJSON: "say" per sentence, then "turn" or "error").
 * A plain JSON response (no sentences) is handled like apiForm/api.
 */
export async function apiStream<T>(
  path: string,
  body: FormData | { json: unknown },
  onSay: (text: string, slow: boolean) => void,
): Promise<StreamResult<T>> {
  let res: Response;
  try {
    const isForm = body instanceof FormData;
    res = await fetch(path, {
      method: "POST",
      headers: isForm ? { Accept: NDJSON } : { Accept: NDJSON, "Content-Type": "application/json" },
      body: isForm ? body : JSON.stringify(body.json),
      cache: "no-store",
    });
  } catch {
    return { ok: false, spoke: false, problem: { status: 0, code: "network", title: "We couldn't reach the server." } };
  }
  if (!(res.headers.get("content-type") ?? "").includes(NDJSON) || !res.body) return { ...(await toResult<T>(res)), spoke: false };

  let spoke = false;
  const cut = (): StreamResult<T> => ({ ok: false, spoke, problem: { status: 0, code: "network", title: "We couldn't reach the server." } });
  const handle = (line: string): StreamResult<T> | null => {
    let ev: { type?: string; text?: unknown; slow?: unknown; turn?: unknown; problem?: Problem };
    try {
      ev = JSON.parse(line);
    } catch {
      return null;
    }
    if (ev.type === "say" && typeof ev.text === "string") {
      spoke = true;
      onSay(ev.text, ev.slow === true);
      return null;
    }
    if (ev.type === "turn" && ev.turn) return { ok: true, spoke, data: ev.turn as T };
    if (ev.type === "error" && ev.problem) return { ok: false, spoke, problem: ev.problem };
    return null;
  };
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (value) buf += dec.decode(value, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        const r = line ? handle(line) : null;
        if (r) return r;
      }
      if (done) break;
    }
  } catch {
    return cut();
  }
  return (buf.trim() && handle(buf.trim())) || cut();
}

async function toResult<T>(res: Response): Promise<ApiResult<T>> {
  const body = await res.json().catch(() => null);
  if (res.ok) return { ok: true, data: body as T };
  return {
    ok: false,
    problem: {
      status: res.status,
      code: body?.code,
      title: typeof body?.title === "string" ? body.title : "Something went wrong on our side.",
      detail: typeof body?.detail === "string" ? body.detail : undefined,
    },
  };
}
