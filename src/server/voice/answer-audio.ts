// Voice answers: POST /api/interviews/:id/answer-audio (multipart).
//
// audio blob -> checks (type allowlist, magic bytes, 4 MB cap) -> Groq speech-to-text -> hallucination
// guard -> submitAnswer(), the exact pipeline of a typed answer (save, gap check, interviewer, scoring,
// idempotency, retry). The response is the text route's response (interviewer message + progress).
// The transcript stays on the server; the audio is never stored (it is dropped after transcription).
// Neither is ever logged.
import { z } from "zod";
import { RawSignalsSchema } from "@/lib/integrity";
import { AUDIO_CONTENT_TYPES, VOICE_CONFIG } from "@/lib/voice/config";
import { HttpError, parseOr422 } from "@/server/http";
import { DEFAULT_TIMING, isIdle } from "@/server/interview/flow";
import { ANSWER_MAX_CHARS, AnswerBodySchema, type CandidateTurn } from "@/server/interview/public";
import { loadOwned, submitAnswer, type ServiceDeps } from "@/server/interview/service";
import { SttError, cleanTranscript, whisperPrompt, type SttClient } from "./stt";

export interface VoiceDeps extends ServiceDeps {
  /** Lazy, like the LLM: a missing config only fails voice answers. */
  stt: () => SttClient;
}

/** Whole request: the audio plus a few small fields. */
export const MAX_AUDIO_BODY_BYTES = VOICE_CONFIG.maxUploadBytes + 64 * 1024;

export const AudioFieldsSchema = z.strictObject({
  idempotencyKey: AnswerBodySchema.shape.idempotencyKey,
  inputMode: z.literal("voice"),
  /** The same integrity JSON the text route takes, as a string field. */
  signals: z
    .string()
    .max(16_000)
    .optional()
    .transform((s, ctx) => {
      if (s === undefined || s === "") return undefined;
      try {
        return JSON.parse(s) as unknown;
      } catch {
        ctx.addIssue({ code: "custom", message: "signals is not JSON" });
        return z.NEVER;
      }
    })
    .pipe(RawSignalsSchema.optional()),
  /** Client-measured clip length and loudness: clips that are too short or silent skip transcription. */
  durationMs: z.coerce.number().int().min(0).max(30 * 60_000).optional(),
  peakLevel: z.coerce.number().min(0).max(1).optional(),
});

export interface AudioAnswerInput extends z.infer<typeof AudioFieldsSchema> {
  audio: Blob;
  audioType: (typeof AUDIO_CONTENT_TYPES)[number];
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

  const audio = form.get("audio");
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

  const fields: Record<string, string> = {};
  for (const [k, v] of form.entries()) {
    if (k === "audio") continue;
    if (typeof v !== "string" || k in fields) throw new HttpError(422, "invalid_input", "Some fields are missing or invalid.", `Check: ${k}.`);
    fields[k] = v;
  }
  const parsed = parseOr422(AudioFieldsSchema, fields);
  return { ...parsed, audio, audioType: sniffed };
}

const EXT: Record<AudioAnswerInput["audioType"], string> = {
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

/**
 * Transcribe a spoken answer and pass it through the text-answer pipeline. Returns exactly what the
 * text route returns. The transcript is never part of the result.
 */
export async function submitAudioAnswer(
  deps: VoiceDeps,
  userId: string,
  interviewId: string,
  input: AudioAnswerInput,
): Promise<CandidateTurn> {
  const answer = (text: string) => submitAnswer(deps, userId, interviewId, { idempotencyKey: input.idempotencyKey, text, signals: input.signals }, { inputMode: "voice" });

  // Ownership first (someone else's interview looks missing), before any speech-to-text cost.
  const interview = await loadOwned(deps.repo, userId, interviewId);

  // Idempotent replay: this answer was already transcribed and saved; never transcribe it twice.
  const saved = await deps.repo.findTurnByKey(interviewId, input.idempotencyKey);
  if (saved) return answer(saved.text);

  // Finished, abandoned or idle past the limit: let the shared pipeline raise the usual error (nothing is saved).
  const now = deps.now?.() ?? new Date();
  if (interview.status !== "in_progress" || isIdle(interview.lastActivityAt, now, { ...DEFAULT_TIMING, ...deps.timing })) {
    return answer("");
  }

  let text = "";
  if (!skipTranscription(input)) {
    let stt: SttClient;
    try {
      stt = deps.stt();
    } catch {
      deps.log?.("speech-to-text unavailable: config");
      throw sttUnavailable();
    }
    try {
      const result = await stt.transcribe({
        audio: input.audio,
        filename: `answer.${EXT[input.audioType]}`,
        prompt: whisperPrompt(interview.candidateProfile?.stack),
      });
      text = cleanTranscript(result).slice(0, ANSWER_MAX_CHARS);
    } catch (e) {
      deps.log?.(`speech-to-text failed: ${e instanceof SttError ? `${e.kind}${e.status ? ` ${e.status}` : ""}` : "error"}`);
      throw sttUnavailable();
    }
  }
  return answer(text);
}

/** Calm, retryable: the client says "One moment…", retries, then offers typing for this answer. */
const sttUnavailable = () =>
  new HttpError(503, "stt_unavailable", "We couldn't catch that just now.", "Please try again in a moment, or type this answer.", { "Retry-After": "2" });
