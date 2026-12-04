// Style rules for everything the interviewer says (spec section 7), as pure checks. Used by the brain's
// guard while it streams and by the simulation harness's automatic checks.
import { normalizeForMatch } from "./guard";

/** Words and phrases the interviewer never says to a candidate. */
export const BANNED_PHRASES =
  /\b(wrong|incorrect|actually|unfortunately|as an ai language model|great answer|great question|good question|good point|excellent|perfect|impressive|well done|nice answer|good answer|that'?s (correct|right)|exactly right)\b/i;

export function bannedPhrase(text: string): string | null {
  const m = BANNED_PHRASES.exec(text);
  return m ? m[0].toLowerCase() : null;
}

export const words = (t: string): string[] =>
  normalizeForMatch(t)
    .replace(/[^\p{L}\p{N}\s']/gu, " ")
    .split(/\s+/)
    .filter(Boolean);

export const wordCount = (t: string) => t.trim().split(/\s+/).filter(Boolean).length;

/** Question marks in a text (one question at a time). */
export const questionCount = (t: string) => (t.match(/\?/g) ?? []).length;

/** A run of this many consecutive candidate words in a message counts as reading them back. */
export const QUOTE_WINDOW_WORDS = 8;

export function quotesCandidate(message: string, candidateTexts: string[], window = QUOTE_WINDOW_WORDS): boolean {
  const msg = ` ${words(message).join(" ")} `;
  for (const text of candidateTexts) {
    const w = words(text);
    for (let i = 0; i + window <= w.length; i++) {
      if (msg.includes(` ${w.slice(i, i + window).join(" ")} `)) return true;
    }
  }
  return false;
}

/** A run of six consecutive words from a private reference point (a hint at the answer). */
export function leaksKeyPoint(message: string, keyPoints: string[], window = 6): boolean {
  return quotesCandidate(message, keyPoints, window);
}

const STOP = new Set(
  "a an the and or but so to of in on at for with from by about as is are was were be been it its it's this that these those you your you're i i'm me my we our us they them their he she what how why when where which who do does did can could would should will have has had there here then than just more some any one into over if not no yes okay right".split(
    " ",
  ),
);

/** Four-word phrases with at least two content words. */
export function phrases(text: string, n = 4): string[] {
  const w = words(text);
  const out: string[] = [];
  for (let i = 0; i + n <= w.length; i++) {
    const g = w.slice(i, i + n);
    if (g.filter((x) => !STOP.has(x)).length >= 2) out.push(g.join(" "));
  }
  return out;
}

/** The first phrase of `text` that also appears in one of `recent` (null when none). */
export function repeatedPhrase(text: string, recent: string[]): string | null {
  const seen = new Set(recent.flatMap((r) => phrases(r)));
  return phrases(text).find((p) => seen.has(p)) ?? null;
}

/** The first two words, lower-cased ("so how", "okay what"). */
export function opener(text: string): string {
  return words(text).slice(0, 2).join(" ");
}

/** Markdown, list markers, code or symbols that should never be spoken. */
export function unspeakable(text: string): boolean {
  return /(^|\s)([-*•]\s|\d+\.\s)|[`#*_<>{}[\]|\\]|https?:\/\//.test(text);
}
