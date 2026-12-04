// Streamed interviewer replies (NDJSON). No Next.js imports, so it is unit-tested directly.
//
// The answer routes call `replyResponse(run, stream)`. `run` produces the reply and hands each sentence
// to `onSentence` as soon as it is ready. With streaming:
//   - nothing spoken yet and it fails -> a normal problem response (the client handles it as before)
//   - finished without any sentence (e.g. a chunk acknowledgement) -> plain JSON
//   - otherwise an NDJSON stream: {"type":"say","text":...} per sentence, then {"type":"turn",...}
//     or {"type":"error","problem":...} if it failed after speaking began.
// Without streaming, plain JSON exactly as before.
import { HttpError, errorResponse, json } from "@/server/http";
import { describeError, logEvent } from "@/server/log";
import { currentRequestId } from "@/server/request-context";
import { CandidateTurnSchema, NDJSON, StreamEventSchema, type StreamEvent } from "./public";

export type SentenceSink = ((sentence: string, hint?: { slow?: boolean }) => void) | undefined;

/** Whether the client asked for a streamed reply. */
export function wantsStream(req: Request): boolean {
  return (req.headers.get("accept") ?? "").toLowerCase().includes(NDJSON);
}

function problemOf(e: unknown, where: string, requestId: string): Extract<StreamEvent, { type: "error" }>["problem"] {
  if (e instanceof HttpError) return { status: e.status, code: e.code, title: e.title, ...(e.detail ? { detail: e.detail } : {}), requestId };
  logEvent("error", where, "unexpected error after streaming began", { error: describeError(e), requestId });
  return { status: 500, code: "internal_error", title: "Something went wrong on our side.", detail: "Please try again in a moment.", requestId };
}

const sayEvent = (s: { text: string; slow: boolean }): StreamEvent => (s.slow ? { type: "say", text: s.text, slow: true } : { type: "say", text: s.text });

type Done = { ok: true; value: unknown } | { ok: false; error: unknown };

export async function replyResponse(run: (onSentence: SentenceSink) => Promise<unknown>, stream: boolean, where: string): Promise<Response> {
  if (!stream) {
    try {
      return json(await run(undefined));
    } catch (e) {
      return errorResponse(e, where);
    }
  }

  const requestId = currentRequestId();
  const queue: { text: string; slow: boolean }[] = [];
  let done: Done | null = null;
  // One pending waiter at a time; `poke` wakes it (or marks that something happened before it waited).
  let waiter: (() => void) | null = null;
  let poked = false;
  const poke = () => {
    poked = true;
    const w = waiter;
    waiter = null;
    w?.();
  };
  const next = () =>
    new Promise<void>((resolve) => {
      if (poked) {
        poked = false;
        resolve();
      } else {
        waiter = () => {
          poked = false;
          resolve();
        };
      }
    });

  void run((s, hint) => {
    queue.push({ text: s, slow: !!hint?.slow });
    poke();
  }).then(
    (value) => {
      done = { ok: true, value };
      poke();
    },
    (error: unknown) => {
      done = { ok: false, error };
      poke();
    },
  );

  // Wait for the first sentence or the end.
  while (queue.length === 0 && done === null) await next();
  if (queue.length === 0) {
    const d = done as Done | null;
    if (d?.ok) return json(d.value);
    return errorResponse(d?.error, where);
  }

  const enc = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const write = (ev: StreamEvent) => controller.enqueue(enc.encode(`${JSON.stringify(StreamEventSchema.parse(ev))}\n`));
      for (;;) {
        while (queue.length) write(sayEvent(queue.shift()!));
        if (done !== null) break;
        await next();
      }
      while (queue.length) write(sayEvent(queue.shift()!));
      const d = done as Done | null;
      if (d?.ok) {
        const turn = CandidateTurnSchema.safeParse(d.value);
        write(turn.success ? { type: "turn", turn: turn.data } : { type: "error", problem: problemOf(new Error("bad turn"), where, requestId) });
      } else {
        write({ type: "error", problem: problemOf(d?.error, where, requestId) });
      }
      controller.close();
    },
  });
  return new Response(body, {
    status: 200,
    headers: { "Content-Type": `${NDJSON}; charset=utf-8`, "Cache-Control": "no-store", "X-Accel-Buffering": "no" },
  });
}

/** Read an NDJSON reply body (client and tests). Yields each event as it arrives. */
export async function* readStreamEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<StreamEvent> {
  const reader = body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (value) buf += dec.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const parsed = StreamEventSchema.safeParse(JSON.parse(line));
      if (parsed.success) yield parsed.data;
    }
    if (done) break;
  }
  const rest = buf.trim();
  if (rest) {
    const parsed = StreamEventSchema.safeParse(JSON.parse(rest));
    if (parsed.success) yield parsed.data;
  }
}
