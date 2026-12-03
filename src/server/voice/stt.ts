// Speech-to-text for voice answers: Groq audio/transcriptions (Whisper), server-side only.
// The audio is sent once per try and never stored; neither the audio nor the transcript is logged.
// The transcript goes into the same pipeline as a typed answer and is never returned to the browser.
import { VOICE_CONFIG } from "@/lib/voice/config";

export interface SttSegment {
  text: string;
  no_speech_prob?: number;
  avg_logprob?: number;
  compression_ratio?: number;
}

export interface SttResult {
  text: string;
  /** Clip length in seconds, when the service reports it. */
  duration: number | null;
  segments: SttSegment[];
}

export type SttErrorKind = "rate_limited" | "unavailable" | "timeout" | "network" | "bad_request" | "bad_response";

export class SttError extends Error {
  readonly kind: SttErrorKind;
  readonly status?: number;
  constructor(kind: SttErrorKind, status?: number) {
    super(`speech-to-text failed: ${kind}${status ? ` ${status}` : ""}`);
    this.name = "SttError";
    this.kind = kind;
    this.status = status;
  }
}

export interface SttInput {
  audio: Blob;
  filename: string;
  /** Recognition hint (the candidate's stack terms). Never instructions. */
  prompt?: string;
}

export interface SttClient {
  transcribe(input: SttInput): Promise<SttResult>;
}

export interface GroqSttOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  retries?: number;
  retryBaseMs?: number;
  timeoutMs?: number;
}

const RETRYABLE = new Set(["rate_limited", "unavailable", "timeout", "network"]);
const MAX_RETRY_AFTER_MS = 5000;

function parseResult(body: unknown): SttResult {
  if (!body || typeof body !== "object" || typeof (body as { text?: unknown }).text !== "string") {
    throw new SttError("bad_response");
  }
  const b = body as { text: string; duration?: unknown; segments?: unknown };
  const segments = Array.isArray(b.segments)
    ? b.segments
        .filter((s): s is Record<string, unknown> => !!s && typeof s === "object" && typeof (s as { text?: unknown }).text === "string")
        .map((s) => ({
          text: s.text as string,
          no_speech_prob: typeof s.no_speech_prob === "number" ? s.no_speech_prob : undefined,
          avg_logprob: typeof s.avg_logprob === "number" ? s.avg_logprob : undefined,
          compression_ratio: typeof s.compression_ratio === "number" ? s.compression_ratio : undefined,
        }))
    : [];
  return { text: b.text, duration: typeof b.duration === "number" ? b.duration : null, segments };
}

/** Groq Whisper client with timeout and retries (429, 5xx, timeouts, network) with backoff + jitter. */
export function createGroqStt(opts: GroqSttOptions): SttClient {
  const doFetch = opts.fetch ?? fetch;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const random = opts.random ?? Math.random;
  const retries = opts.retries ?? VOICE_CONFIG.stt.retries;
  const base = opts.retryBaseMs ?? VOICE_CONFIG.stt.retryBaseMs;
  const timeoutMs = opts.timeoutMs ?? VOICE_CONFIG.stt.timeoutMs;
  const url = `${opts.baseUrl.replace(/\/+$/, "")}/audio/transcriptions`;

  async function once(input: SttInput): Promise<SttResult> {
    const form = new FormData();
    form.append("file", input.audio, input.filename);
    form.append("model", opts.model);
    form.append("language", VOICE_CONFIG.stt.language);
    form.append("temperature", String(VOICE_CONFIG.stt.temperature));
    form.append("response_format", "verbose_json");
    if (input.prompt) form.append("prompt", input.prompt);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res: Response;
    try {
      res = await doFetch(url, { method: "POST", headers: { Authorization: `Bearer ${opts.apiKey}` }, body: form, signal: controller.signal });
    } catch (e) {
      throw new SttError(controller.signal.aborted || (e as Error)?.name === "AbortError" ? "timeout" : "network");
    } finally {
      clearTimeout(timer);
    }
    if (res.ok) return parseResult(await res.json().catch(() => null));
    const retryAfter = Number(res.headers.get("retry-after"));
    const err = new SttError(res.status === 429 ? "rate_limited" : res.status >= 500 ? "unavailable" : "bad_request", res.status);
    (err as SttError & { retryAfterMs?: number }).retryAfterMs = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : undefined;
    throw err;
  }

  return {
    async transcribe(input) {
      for (let attempt = 0; ; attempt++) {
        try {
          return await once(input);
        } catch (e) {
          if (!(e instanceof SttError) || !RETRYABLE.has(e.kind) || attempt >= retries) throw e;
          const hinted = (e as SttError & { retryAfterMs?: number }).retryAfterMs;
          const backoff = base * 2 ** attempt * (0.75 + random() * 0.5);
          await sleep(Math.min(MAX_RETRY_AFTER_MS, hinted ?? backoff));
        }
      }
    },
  };
}

// ---------- Guarding against invented text ----------

/** Whole-transcript phrases Whisper is known to invent on silence or noise. Compared after normalizing. */
const HALLUCINATIONS = new Set([
  "thank you for watching",
  "thanks for watching",
  "thank you so much for watching",
  "thank you for listening",
  "thanks for listening",
  "please subscribe",
  "like and subscribe",
  "subscribe",
  "thank you",
  "thank you very much",
  "thanks",
  "bye",
  "bye bye",
  "you",
  "okay",
  "music",
  "silence",
  "applause",
  "the end",
]);
const HALLUCINATION_PATTERNS = [/subtitles? (by|from)/, /amara\.org/, /transcri(bed|ption) by/, /^(\[|\().*(\]|\))$/];

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[^\p{L}\p{N}'.[\]() ]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.\s]+$/, "");

export function isKnownHallucination(text: string): boolean {
  const n = norm(text);
  if (!n) return true;
  if (HALLUCINATIONS.has(n.replace(/[.]/g, "").trim())) return true;
  return HALLUCINATION_PATTERNS.some((re) => re.test(n));
}

/** True when a segment is likely invented (silence, noise or a repetition loop). */
export function dropSegment(s: SttSegment): boolean {
  const c = VOICE_CONFIG.stt;
  if (s.no_speech_prob !== undefined && s.no_speech_prob >= c.maxNoSpeechProb) return true;
  if (s.avg_logprob !== undefined && s.avg_logprob <= c.minAvgLogprob) return true;
  if (s.compression_ratio !== undefined && s.compression_ratio > c.maxCompressionRatio) return true;
  return false;
}

/**
 * The answer text from a transcription, or "" when nothing real was said: clips under the minimum
 * length, segments that look invented, and known silence hallucinations become an empty answer, which
 * takes the existing gentle re-ask path.
 */
export function cleanTranscript(result: SttResult): string {
  if (result.duration !== null && result.duration * 1000 < VOICE_CONFIG.minClipMs) return "";
  const text = result.segments.length
    ? result.segments
        .filter((s) => !dropSegment(s))
        .map((s) => s.text.trim())
        .filter(Boolean)
        .join(" ")
    : result.text;
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean || isKnownHallucination(clean)) return "";
  return clean;
}

/** Recognition hint from the candidate's stack terms: letters, digits and a few symbols, max 200 chars. */
export function whisperPrompt(stack: readonly string[] | null | undefined): string | undefined {
  if (!stack?.length) return undefined;
  const max = VOICE_CONFIG.stt.promptMaxChars;
  const terms: string[] = [];
  let length = 0;
  for (const raw of stack) {
    const term = raw
      .normalize("NFKC")
      .replace(/[^\p{L}\p{N} .+#/-]/gu, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 40);
    if (term.length < 2 || terms.includes(term)) continue;
    const add = (terms.length ? 2 : 0) + term.length;
    if (length + add > max) break;
    terms.push(term);
    length += add;
  }
  return terms.length ? terms.join(", ") : undefined;
}
