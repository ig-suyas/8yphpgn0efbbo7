// Voice answers: POST /api/interviews/:id/answer-audio (multipart).
//
// audio blob -> checks (type allowlist, magic bytes, 4 MB cap) -> Groq speech-to-text -> hallucination
// guard -> submitAnswer(), the exact pipeline of a typed answer (save, brain, scoring, idempotency,
// retry). The response is the text route's response (interviewer message + progress), streamed when
// asked. Long answers arrive in chunks cut at pauses, transcribed while the candidate is still talking.
// The transcript stays on the server; the audio is never stored (it is dropped after transcription).
// Neither is ever logged.
import { z } from "zod";
import { RawSignalsSchema } from "@/lib/integrity";
import { AUDIO_CONTENT_TYPES, VOICE_CONFIG } from "@/lib/voice/config";
import { HttpError, parseOr422 } from "@/server/http";
import { DEFAULT_TIMING, classifyAnswer, isIdle } from "@/server/interview/flow";
import { ANSWER_MAX_CHARS, AnswerBodySchema, ReplyTimingSchema, type CandidateTurn, type ChunkAck } from "@/server/interview/public";
import type { InterviewRecord } from "@/server/interview/repo";
import { loadOwned, submitAnswer, type SentenceHandler, type ServiceDeps } from "@/server/interview/service";
import { SttError, cleanTranscript, whisperPrompt, type SttClient } from "./stt";

export interface VoiceDeps extends ServiceDeps {
  /** Lazy, like the LLM: a missing config only fails voice answers. */
  stt: () => SttClient;
}

/** Whole request: the audio plus a few small fields. */
export const MAX_AUDIO_BODY_BYTES = VOICE_CONFIG.maxUploadBytes + 64 * 1024;

const jsonField = <T extends z.ZodType>(schema: T, max: number) =>
  z
    .string()
    .max(max)
    .optional()
    .transform((s, ctx) => {
      if (s === undefined || s === "") return undefined;
      try {
        return JSON.parse(s) as unknown;
      } catch {
        ctx.addIssue({ code: "custom", message: "not JSON" });
        return z.NEVER;
      }
    })
    .pipe(schema.optional());

/** Most chunks one spoken answer may be cut into. */
export const MAX_ANSWER_PARTS = 200;

export const AudioFieldsSchema = z.strictObject({
  idempotencyKey: AnswerBodySchema.shape.idempotencyKey,
  inputMode: z.literal("voice"),
  /** The same integrity JSON the text route takes, as a string field. */
  signals: jsonField(RawSignalsSchema, 16_000),
  /** How the previous reply played (admin-only latency view), as a string field. */
  replyTiming: jsonField(ReplyTimingSchema, 4_000),
  /** Client-measured clip length and loudness: clips that are too short or silent skip transcription. */
  durationMs: z.coerce.number().int().min(0).max(30 * 60_000).optional(),
  peakLevel: z.coerce.number().min(0).max(1).optional(),
  /** Chunked answers: this audio is chunk `part` (0-based) of the answer, cut at a pause. */
  part: z.coerce.number().int().min(0).max(MAX_ANSWER_PARTS - 1).optional(),
  /** "1" on the request that ends the answer; `parts` is how many chunks it has in total. */
  final: z.literal("1").optional(),
  parts: z.coerce.number().int().min(1).max(MAX_ANSWER_PARTS).optional(),
});

export interface AudioAnswerInput extends z.infer<typeof AudioFieldsSchema> {
  /** Absent only on a final request whose last chunk was already sent. */
  audio?: Blob;
  audioType?: (typeof AUDIO_CONTENT_TYPES)[number];
}

export type AudioMode = "chunk" | "final" | "single";

export function audioMode(input: Pick<AudioAnswerInput, "part" | "final">): AudioMode {
  if (input.final === "1") return "final";
  return input.part !== undefined ? "chunk" : "single";
}

const tooLarge = () => new HttpError(413, "payload_too_large", "That answer is too long to send.", "Please try a shorter answer, or type it.");

/** Read the request body with a hard byte cap (also when Content-Length is missing or wrong). */
async function readCapped(req: Request, max: number): Promise<ArrayBuffer> {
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

/** Container magic bytes for the allowed types (a renamed text file is rejected). */
export function sniffAudio(head: Uint8Array): (typeof AUDIO_CONTENT_TYPES)[number] | null {
  const ascii = (from: number, to: number) => String.fromCharCode(...head.subarray(from, to));
  if (head.length >= 4 && head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) return "audio/webm";
  if (head.length >= 4 && ascii(0, 4) === "OggS") return "audio/ogg";
  if (head.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WAVE") return "audio/wav";
  if (head.length >= 8 && ascii(4, 8) === "ftyp") return "audio/mp4";
  return null;
}

/** Parse and check the multipart body. Problem-details errors for anything off. */
export async function readAudioForm(req: Request): Promise<AudioAnswerInput> {
  const type = req.headers.get("content-type") ?? "";
  if (!type.toLowerCase().startsWith("multipart/form-data")) {
    throw new HttpError(415, "unsupported_media_type", "Send the answer as multipart form data.");
  }
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > MAX_AUDIO_BODY_BYTES) throw tooLarge();
  const raw = await readCapped(req, MAX_AUDIO_BODY_BYTES);

  let form: FormData;
  try {
    form = await new Response(raw, { headers: { "content-type": type } }).formData();
  } catch {
    throw new HttpError(400, "invalid_form", "The request body is not valid form data.");
  }

  const fields: Record<string, string> = {};
  for (const [k, v] of form.entries()) {
    if (k === "audio") continue;
    if (typeof v !== "string" || k in fields) throw new HttpError(422, "invalid_input", "Some fields are missing or invalid.", `Check: ${k}.`);
    fields[k] = v;
  }
  const parsed = parseOr422(AudioFieldsSchema, fields);
  if (parsed.final === "1" && parsed.parts === undefined) throw new HttpError(422, "invalid_input", "Some fields are missing or invalid.", "Check: parts.");

  const audio = form.get("audio");
  if (audio === null && parsed.final === "1") return parsed;
  if (!(audio instanceof Blob) || audio.size === 0) {
    throw new HttpError(422, "invalid_input", "Some fields are missing or invalid.", "Check: audio.");
  }
  if (audio.size > VOICE_CONFIG.maxUploadBytes) throw tooLarge();
  const declaredType = audio.type.split(";")[0].trim().toLowerCase();
  const allowed = (AUDIO_CONTENT_TYPES as readonly string[]).includes(declaredType);
  const sniffed = sniffAudio(new Uint8Array(await audio.slice(0, 16).arrayBuffer()));
  if (!allowed || !sniffed) {
    throw new HttpError(415, "unsupported_audio", "That audio format isn't supported.", "Please type this answer instead.");
  }
  return { ...parsed, audio, audioType: sniffed };
}

const EXT: Record<NonNullable<AudioAnswerInput["audioType"]>, string> = {
  "audio/webm": "webm",
  "audio/ogg": "ogg",
  "audio/mp4": "m4a",
  "audio/wav": "wav",
};

/** Too short or near-silent (client-measured): an empty answer, without calling speech-to-text. */
export function skipTranscription(input: Pick<AudioAnswerInput, "durationMs" | "peakLevel">): boolean {
  if (input.durationMs !== undefined && input.durationMs < VOICE_CONFIG.minClipMs) return true;
  if (input.peakLevel !== undefined && input.peakLevel < VOICE_CONFIG.minPeakLevel) return true;
  return false;
}

/** Words after which a speaker is usually not finished. */
const TRAILING = new Set("and so because but or um uh erm hmm like then which that if when to the a an of with for my our is was".split(" "));

/**
 * How a transcribed chunk ends: "trailing" (a dangling "and", "so", "um", or "...") tells the browser
 * to wait longer before treating the silence as the end of the answer; "complete" (a full stop) lets
 * it answer a little sooner; "question" (a question or a repeat request) means no "mm-hm" before the
 * reply. Never returns any of the words.
 */
export function tailOf(text: string): ChunkAck["tail"] {
  const t = text.trim();
  if (!t) return "none";
  const cls = classifyAnswer(t);
  if (cls === "repeat" || cls === "moment" || /\?["')\]]*$/.test(t)) return "question";
  if (/(\.\.\.|…|,|-|—)$/.test(t)) return "trailing";
  const last = t.replace(/[^\p{L}\p{N}' ]+$/u, "").split(/\s+/).pop()?.toLowerCase() ?? "";
  if (TRAILING.has(last)) return "trailing";
  if (/[.!?]$/.test(t)) return "complete";
  return "none";
}

async function transcribe(deps: VoiceDeps, interview: InterviewRecord, input: AudioAnswerInput): Promise<{ text: string; ms: number }> {
  if (!input.audio || !input.audioType || skipTranscription(input)) return { text: "", ms: 0 };
  let stt: SttClient;
  try {
    stt = deps.stt();
  } catch {
    deps.log?.("speech-to-text unavailable: config");
    throw sttUnavailable();
  }
  const t0 = performance.now();
  try {
    const result = await stt.transcribe({
      audio: input.audio,
      filename: `answer.${EXT[input.audioType]}`,
      prompt: whisperPrompt(interview.candidateProfile?.stack),
    });
    return { text: cleanTranscript(result).slice(0, ANSWER_MAX_CHARS), ms: Math.round(performance.now() - t0) };
  } catch (e) {
    deps.log?.(`speech-to-text failed: ${e instanceof SttError ? `${e.kind}${e.status ? ` ${e.status}` : ""}` : "error"}`);
    throw sttUnavailable();
  }
}

/**
 * A spoken answer, in one of three shapes:
 *  - chunk: one piece cut at a pause while the candidate is still talking. It is transcribed now and
 *    kept on the server; the reply is only { received, tail }.
 *  - final: the end of the answer (optionally with the last piece). The pieces are joined in order
 *    and go through the text-answer pipeline.
 *  - single: the whole answer in one clip (older clients and fallbacks).
 * The transcript is never part of any result.
 */
export async function submitAudioAnswer(
  deps: VoiceDeps,
  userId: string,
  interviewId: string,
  input: AudioAnswerInput,
  onSentence?: SentenceHandler,
): Promise<CandidateTurn | ChunkAck> {
  const receivedAt = performance.now();
  const mode = audioMode(input);
  const answer = (text: string, sttMs?: number) =>
    submitAnswer(
      deps,
      userId,
      interviewId,
      { idempotencyKey: input.idempotencyKey, text, signals: input.signals, replyTiming: input.replyTiming },
      { inputMode: "voice", onSentence, sttMs, receivedAt },
    );

  // Ownership first (someone else's interview looks missing), before any speech-to-text cost.
  const interview = await loadOwned(deps.repo, userId, interviewId);

  // Idempotent replay: this answer was already transcribed and saved; never transcribe it twice.
  const saved = await deps.repo.findTurnByKey(interviewId, input.idempotencyKey);
  if (saved) return mode === "chunk" ? { received: true, tail: "none" } : answer(saved.text);

  // Finished, abandoned or idle past the limit: let the shared pipeline raise the usual error (nothing is saved).
  const now = deps.now?.() ?? new Date();
  if (interview.status !== "in_progress" || isIdle(interview.lastActivityAt, now, { ...DEFAULT_TIMING, ...deps.timing })) {
    return answer("");
  }

  if (mode === "single") {
    const { text, ms } = await transcribe(deps, interview, input);
    return answer(text, ms);
  }

  if (mode === "chunk") {
    const { text } = await transcribe(deps, interview, input);
    await deps.repo.putAnswerPart(interviewId, input.idempotencyKey, input.part!, text, now);
    // Keep the table small: pieces of answers that were never finished are dropped after a day.
    if (input.part === 0) await deps.repo.deleteStaleAnswerParts(new Date(now.getTime() - 24 * 3_600_000)).catch(() => {});
    return { received: true, tail: tailOf(text) };
  }

  // Final: the last piece (if sent) plus the stored ones, in order.
  const total = input.parts!;
  let sttMs = 0;
  if (input.audio) {
    const last = await transcribe(deps, interview, input);
    sttMs = last.ms;
    await deps.repo.putAnswerPart(interviewId, input.idempotencyKey, input.part ?? total - 1, last.text, now);
  }
  const pieces = (await deps.repo.listAnswerParts(interviewId, input.idempotencyKey)).filter((p) => p.part < total).sort((a, b) => a.part - b.part);
  if (pieces.length < total) deps.log?.(`voice answer joined with ${total - pieces.length} missing piece(s)`);
  const text = pieces
    .map((p) => p.text.trim())
    .filter(Boolean)
    .join(" ")
    .slice(0, ANSWER_MAX_CHARS);
  const result = await answer(text, sttMs);
  await deps.repo.deleteAnswerParts(interviewId, input.idempotencyKey).catch(() => {});
  return result;
}

/** Calm, retryable: the client says "One moment…", retries, then offers typing for this answer. */
const sttUnavailable = () =>
  new HttpError(503, "stt_unavailable", "We couldn't catch that just now.", "Please try again in a moment, or type this answer.", { "Retry-After": "2" });
