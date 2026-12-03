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
