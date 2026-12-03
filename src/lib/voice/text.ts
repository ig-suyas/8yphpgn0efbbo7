// Sentence splitting, normalization and clip keys for the interviewer's voice. Pure, NO IMPORTS
// (also read by `npm run voice:build` through Node's type stripping). The same functions run in the
// build script and in the browser, so a sentence always maps to the same pre-generated clip.

const ABBREVIATIONS = new Set(["e.g", "i.e", "etc", "vs", "mr", "mrs", "ms", "dr", "approx", "incl", "no", "fig", "cf"]);
/** Segments longer than this are split at a comma or semicolon near the middle (faster first audio). */
export const MAX_SEGMENT_CHARS = 240;
/** "First question:" style lead-ins of at most this many words become their own segment. */
const MAX_LABEL_WORDS = 3;

/** Canonical form of a sentence for matching: unicode, quotes, dashes, case, spaces, trailing punctuation. */
export function normalizeSentence(s: string): string {
  return s
    .normalize("NFKC")
    .replace(/[‘’ʼ`´]/g, "'")
    .replace(/[“”«»]/g, '"')
    .replace(/[‐-―]/g, "-")
    .replace(/…/g, "...")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[\s.,:;!]+$/u, "") // a question mark is kept: it changes the intonation
    .trim();
}

function splitLong(segment: string): string[] {
  if (segment.length <= MAX_SEGMENT_CHARS) return [segment];
  const mid = segment.length / 2;
  let best = -1;
  const re = /[;,]\s+/g;
  for (let m = re.exec(segment); m; m = re.exec(segment)) {
    const at = m.index + 1;
    if (best < 0 || Math.abs(at - mid) < Math.abs(best - mid)) best = at;
  }
  if (best <= 0) return [segment];
  return [...splitLong(segment.slice(0, best).trim()), ...splitLong(segment.slice(best).trim())];
}

function splitLabel(segment: string): string[] {
  const m = /^([^.?!:\n]+):\s+(\S[\s\S]*)$/.exec(segment);
  if (!m) return [segment];
  const words = m[1].trim().split(/\s+/).length;
  return words <= MAX_LABEL_WORDS ? [`${m[1].trim()}:`, m[2].trim()] : [segment];
}

function splitParagraph(p: string): string[] {
  const out: string[] = [];
  let start = 0;
  // A boundary: end punctuation (plus closing quotes/brackets), whitespace, then an upper-case letter, digit or opening quote.
  const re = /([.!?…]+["'’”)\]]*)\s+(?=["'‘“(\[]?[A-Z0-9])/g;
  for (let m = re.exec(p); m; m = re.exec(p)) {
    const end = m.index + m[1].length;
    const before = p.slice(start, m.index);
    const lastWord = (before.split(/\s+/).pop() ?? "").toLowerCase().replace(/^[("'“]+/, "");
    if (m[1] === "." && ABBREVIATIONS.has(lastWord)) continue;
    out.push(p.slice(start, end).trim());
    start = end;
  }
  out.push(p.slice(start).trim());
  return out.filter(Boolean);
}

/** Split an interviewer message into short speakable segments (sentences, lead-in labels, long-sentence halves). */
export function splitSentences(text: string): string[] {
  return text
    .split(/\n+/)
    .map((p) => p.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .flatMap(splitParagraph)
    .flatMap(splitLabel)
    .flatMap(splitLong)
    .filter((s) => /[\p{L}\p{N}]/u.test(s));
}

/** Hex sha256 of the normalized sentence: the manifest key. Uses Web Crypto (browser and Node 24). */
export async function clipKey(sentence: string): Promise<string> {
  const data = new TextEncoder().encode(normalizeSentence(sentence));
  const digest = await globalThis.crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export interface ClipEntry {
  /** File name under /voice/. */
  file: string;
  /** Duration in milliseconds. */
  ms: number;
}

export interface VoiceManifest {
  version: 1;
  voice: string;
  speed: number;
  model: string;
  dtype: string;
  format: string;
  clips: Record<string, ClipEntry>;
}

/** The clip for a sentence, or null. */
export async function findClip(manifest: Pick<VoiceManifest, "clips"> | null, sentence: string): Promise<ClipEntry | null> {
  if (!manifest) return null;
  return manifest.clips[await clipKey(sentence)] ?? null;
}
