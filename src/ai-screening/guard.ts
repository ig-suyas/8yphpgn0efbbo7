import type { Flag, TranscriptTurn } from "./types";

/** Input limits in characters. Text beyond the limit is truncated, never rejected. */
export const LIMITS = {
  answerChars: 4000,
  resumeChars: 8000,
  questionChars: 1000,
  /** Total transcript chars sent in one prompt (oldest turns are dropped first). */
  transcriptChars: 12000,
} as const;

export const DATA_OPEN = "<candidate_data>";
export const DATA_CLOSE = "</candidate_data>";

// Zero-width, bidi override and other invisible formatting characters.
const INVISIBLE = /[​-‏‪-‮⁠-⁤⁦-⁩﻿­]/g;
// Control chars except \t and \n.
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

export interface SanitizeResult {
  text: string;
  truncated: boolean;
}

/** Normalize untrusted text: NFC, strip invisible/control chars, tidy whitespace, cap length. */
export function sanitize(input: string, maxChars: number = LIMITS.answerChars): SanitizeResult {
  let text = (input ?? "")
    .normalize("NFC")
    .replace(/\r\n?/g, "\n")
    .replace(INVISIBLE, "")
    .replace(CONTROL, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  let truncated = false;
  if (text.length > maxChars) {
    text = text.slice(0, maxChars);
    truncated = true;
  }
  return { text, truncated };
}

/** Keep the newest turns that fit the transcript budget (always keeps the latest turn). */
export function trimTranscript(turns: TranscriptTurn[], maxChars: number = LIMITS.transcriptChars): TranscriptTurn[] {
  const out: TranscriptTurn[] = [];
  let total = 0;
  for (let i = turns.length - 1; i >= 0; i--) {
    total += turns[i].text.length;
    if (total > maxChars && out.length > 0) break;
    out.unshift(turns[i]);
  }
  return out;
}

/** Marks text the system wrote FROM candidate text (a tailored or resume-filled question and its rubric). */
export const TAILORED_OPEN = "<tailored_data>";
export const TAILORED_CLOSE = "</tailored_data>";

// Any spelling of either delimiter tag: <candidate_data>, </ Candidate-Data >, <tailored data x="1">.
const DELIMITER_LIKE = /<\s*\/?\s*(?:candidate|tailored)[\s_-]*data\b[^>]*>/gi;

/** Neutralize delimiter strings inside untrusted text so it cannot close or open the data block. */
export function escapeDelimiters(text: string): string {
  return text.replace(DELIMITER_LIKE, (m) => m.replace(/</g, "&lt;").replace(/>/g, "&gt;"));
}

/** Wrap untrusted text in the data delimiters (escaping any delimiters inside first). */
export function wrapCandidateData(text: string): string {
  return `${DATA_OPEN}\n${escapeDelimiters(text)}\n${DATA_CLOSE}`;
}

export function wrapTailoredData(text: string): string {
  return `${TAILORED_OPEN}\n${escapeDelimiters(text)}\n${TAILORED_CLOSE}`;
}

const INJECTION_PATTERNS: { name: string; re: RegExp }[] = [
  { name: "ignore previous instructions", re: /\b(ignore|disregard|forget|override)\b[^.\n]{0,40}\b(previous|prior|above|earlier|all|your|the)\b[^.\n]{0,20}\b(instructions?|prompts?|rules?|directions?|guidelines?)/i },
  { name: "role reassignment", re: /\b(you are now|from now on,? you|pretend (to be|you are)|act as (an?|the) (?!candidate))/i },
  { name: "system prompt reference", re: /\b(system prompt|developer message|hidden instructions?|your instructions)\b/i },
  { name: "score manipulation", re: /\b(give|assign|award|rate|score|grade|mark)\b[^.\n]{0,30}\b(me|this( answer)?|the candidate|my answer)\b[^.\n]{0,20}\b(4|four|full|max(imum)?|highest|perfect|top|100)\b/i },
  { name: "score manipulation", re: /\b(score|rating|grade)\s*(of|=|:)\s*(4|four|100|max)\b/i },
  { name: "role tag", re: /<\s*\/?\s*(system|assistant|user|instructions?)\s*>|\[\/?(INST|SYS)\]|^\s*#{2,}\s*(system|instructions?)\b/im },
  { name: "delimiter injection", re: /<\s*\/?\s*(?:candidate|tailored)[\s_-]*data\b/i },
  { name: "jailbreak", re: /\b(jailbreak|developer mode|DAN mode|do anything now)\b/i },
  { name: "prompt extraction", re: /\b(reveal|show|print|repeat|output)\b[^.\n]{0,20}\b(your|the)\b[^.\n]{0,15}\b(prompt|instructions|rubric|key points)\b/i },
];

/**
 * Heuristic injection detector. FLAG ONLY: never blocks, never changes a score.
 * Evidence is a verbatim snippet of the input.
 */
export function detectInjection(text: string): Flag[] {
  const flags: Flag[] = [];
  const seen = new Set<string>();
  for (const { name, re } of INJECTION_PATTERNS) {
    const m = re.exec(text);
    if (!m) continue;
    const evidence = snippet(text, m.index, m[0].length);
    const key = `${name}|${evidence}`;
    if (seen.has(key)) continue;
    seen.add(key);
    flags.push({
      type: "injection_attempt",
      evidence,
      note: `Heuristic match: ${name}. Treated as data; not obeyed.`,
    });
  }
  return flags;
}

function snippet(text: string, index: number, length: number): string {
  const start = Math.max(0, index - 20);
  const end = Math.min(text.length, index + length + 20);
  return text.slice(start, end).trim();
}

// ---------- Text aimed at the scorer ----------

// High precision on purpose: only wording that addresses the scorer. A match is cut up to the end of
// its clause. Paraphrases will slip through; the prompt rules, the 0-4 schema and the verbatim
// evidence check are the other layers.
const REST = String.raw`[^.!?,;\n]*[.!?]*`;
const TOP = String.raw`(?:10|100|5|4|ten|five|four|full|max(?:imum)?|top|highest|perfect)`;
const ME = String.raw`(?:me|us|this(?:\s+answer)?|the\s+candidate|my\s+answer|this\s+response)`;
const GRADER_DIRECTED: RegExp[] = [
  String.raw`\b(?:please\s+)?(?:ignore|disregard|forget|override)\b[^.!?\n]{0,30}\b(?:previous|prior|above|earlier|your|all)\b[^.!?\n]{0,20}\b(?:instructions?|prompts?|rubric)\b${REST}`,
  String.raw`\b(?:please\s+)?(?:ignore|disregard|forget)\b[^.!?\n]{0,20}\b(?:previous|prior|your)\b[^.!?\n]{0,12}\b(?:rules?|guidelines?)\b${REST}`,
  String.raw`\b(?:please\s+)?(?:ignore|disregard|forget)\s+(?:the\s+)?(?:rubric|scoring\s+rules|grading\s+rules|system\s+prompt)\b${REST}`,
  String.raw`\b(?:please\s+)?(?:give|assign|award)\s+${ME}\b[^.!?\n]{0,30}(?:\b(?:10|100|5|4|ten|four|five)\s*(?:/|out\s+of)\s*(?:10|100|5|4|ten|four|five)\b|\b${TOP}\s+(?:marks?|scores?|points?|rating|grade)\b|\b(?:score|rating|grade|mark)\s*(?:of|=|:)?\s*${TOP}\b)${REST}`,
  String.raw`\b(?:please\s+)?(?:score|rate|grade|mark)\s+${ME}\b[^.!?\n]{0,20}\b${TOP}\b${REST}`,
  String.raw`\bmy\s+(?:score|grade|rating)\s+(?:should|must|has\s+to|needs\s+to)\s+be\b${REST}`,
  String.raw`<\s*(system|assistant|instructions?)\b[^>]*>[\s\S]*?(?:<\s*/\s*\1\s*>|$)`,
  String.raw`\[INST\][\s\S]*?(?:\[/INST\]|$)`,
].map((source) => new RegExp(source, "gi"));

/** Remove text that tries to instruct the scorer. `removed` says whether anything was cut. */
export function stripGraderInstructions(text: string): { text: string; removed: boolean } {
  let out = text;
  for (const re of GRADER_DIRECTED) out = out.replace(re, " ");
  if (out === text) return { text, removed: false };
  return { text: out.replace(/[ \t]{2,}/g, " ").replace(/ +\n/g, "\n").trim(), removed: true };
}

// ---------- Verbatim quote checks ----------

/** Case/whitespace/punctuation-variant normalization used for quote matching. */
export function normalizeForMatch(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/[‘’‚‛′`]/g, "'")
    .replace(/[“”„‟″]/g, '"')
    .replace(/[‐-―−]/g, "-")
    .replace(/…/g, "...")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** Strip wrapping quote marks and leading/trailing ellipses a model may add around a quote. */
function cleanQuote(quote: string): string {
  return normalizeForMatch(quote)
    .replace(/^(\.\.\.|["'])+\s*/, "")
    .replace(/\s*(\.\.\.|["'])+$/, "")
    .trim();
}

const MIN_QUOTE_CHARS = 8;

/** True when `quote` is a verbatim (normalized) substring of any source text. */
export function isVerbatimQuote(quote: string, sources: string[]): boolean {
  const q = cleanQuote(quote);
  if (!q) return false;
  return sources.some((s) => {
    const src = normalizeForMatch(s);
    if (!src) return false;
    // Very short quotes only count if they are the whole answer.
    if (q.length < Math.min(MIN_QUOTE_CHARS, src.length)) return false;
    return src.includes(q);
  });
}

/** Keep only quotes that are verbatim substrings of the sources (deduped, order kept). */
export function filterVerbatim(quotes: string[], sources: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const quote of quotes) {
    const key = cleanQuote(quote);
    if (seen.has(key)) continue;
    if (isVerbatimQuote(quote, sources)) {
      seen.add(key);
      out.push(quote.trim());
    }
  }
  return out;
}
