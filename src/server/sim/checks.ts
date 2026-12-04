// Automatic checks on a simulated interview transcript (spec section 9). Pure functions, unit tested in
// `src/server/tests/sim-checks.test.ts`, used by `npm run sim:interview`.
import { bannedPhrase, CLAIMS_HUMAN, NERVES_TALK, phrases, questionCount, SCORING_TALK, unspeakable, words } from "@/ai-screening/style";
import { classifyAnswer } from "../interview/flow";
import { MIN_CORE_COVERAGE, type TurnMeta } from "../interview/brain-state";

export interface SimTurn {
  role: "interviewer" | "candidate";
  text: string;
  questionId: string | null;
  /** Admin-only: why the interviewer said it (interviewer turns only). */
  meta?: TurnMeta | null;
}

export interface SimTranscript {
  persona: string;
  turns: SimTurn[];
  status: "in_progress" | "completed" | "abandoned";
  /** Simulated wall-clock length (speaking and thinking time). */
  simulatedMs: number;
  /** Distinct core questions asked. */
  coreAsked: number;
}

export interface CheckResult {
  name: string;
  pass: boolean;
  details: string[];
}

/** A repeated phrase may not appear again within this many interviewer messages. */
export const PHRASE_WINDOW = 5;
/** A non-question sentence the interviewer writes is "short" up to this many words. */
export const SHORT_SENTENCE_WORDS = 25;
/** The interview's time target (spec: about 30 to 45 minutes; the hard stop is 45). */
export const TIME_TARGET_MS = 46 * 60_000;
/** More interviewer messages than this does not fit the time target either. */
export const MAX_INTERVIEWER_TURNS = 60;

/** Moves that follow up on what the candidate said (they must reference it). */
export const FOLLOW_UP_DECISIONS = new Set(["probe_gap", "ask_example", "dig_claim", "scenario", "simpler"]);
/** Fixed long texts that are exempt from the "two short sentences" rule. */
const SHAPE_EXEMPT = new Set(["intro", "closing", "ended", "candidate_questions", "boundary_end", "distress"]);

const STOP = new Set(
  "about above after again also always another anything because been before being could does doing done each even every from have having here into just know like long make many more most much must need only other over really same should some such than that their them then there these they thing things think this those through very want were what when where which while will with would your yours yeah okay sure sorry well maybe kind sort probably actually basically pretty little".split(
    " ",
  ),
);

/** Content words for overlap checks (four letters or more, not filler), stemmed to five letters. */
export function contentStems(text: string): Set<string> {
  return new Set(
    words(text)
      .map((w) => w.replace(/'s$/, ""))
      .filter((w) => w.length >= 4 && !STOP.has(w))
      .map((w) => w.slice(0, 5)),
  );
}

export const sentences = (t: string): string[] =>
  t
    .trim()
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

const norm = (t: string) => words(t).join(" ");

/**
 * The part of an interviewer message the brain wrote. Bank questions, bridges and other fixed texts are
 * reviewed by hand and may legitimately say "what can go wrong"; the style rules are for what the model
 * writes. Without a "said" field (fixed moves: intro, repair opener, closing) the whole message counts.
 */
export function ownPart(t: SimTurn): string {
  const said = t.meta?.said;
  return typeof said === "string" ? said.trim() : t.text;
}

const interviewerIdx = (turns: SimTurn[]) => turns.flatMap((t, i) => (t.role === "interviewer" ? [i] : []));

export function checkNoRepeatedPhrase(turns: SimTurn[]): CheckResult {
  const details: string[] = [];
  const idx = interviewerIdx(turns);
  idx.forEach((i, k) => {
    if (k === 0) return;
    const prevCandidate = turns[i - 1]?.role === "candidate" ? turns[i - 1] : null;
    const isRepair = prevCandidate ? classifyAnswer(prevCandidate.text) === "repeat" : false;
    // A rephrase may share words with the message it rephrases (checked separately: never the same sentence).
    const window = idx.slice(Math.max(0, k - PHRASE_WINDOW), k).filter((j) => !(isRepair && j === idx[k - 1]));
    const seen = new Set(window.flatMap((j) => phrases(turns[j].text)));
    const hit = phrases(ownPart(turns[i])).find((p) => seen.has(p));
    if (hit) details.push(`turn ${i + 1}: "${hit}"`);
  });
  return { name: "no repeated phrase within 5 messages", pass: details.length === 0, details };
}

export function checkNoBannedWords(turns: SimTurn[]): CheckResult {
  const details: string[] = [];
  turns.forEach((t, i) => {
    if (t.role !== "interviewer") return;
    const own = ownPart(t);
    const banned = bannedPhrase(own);
    if (banned) details.push(`turn ${i + 1}: banned "${banned}"`);
    if (SCORING_TALK.test(own)) details.push(`turn ${i + 1}: talks about scoring`);
    if (CLAIMS_HUMAN.test(own)) details.push(`turn ${i + 1}: claims to be human`);
    if (NERVES_TALK.test(own)) details.push(`turn ${i + 1}: remarks on nerves`);
    if (unspeakable(t.text)) details.push(`turn ${i + 1}: markdown or symbols`);
  });
  return { name: "no banned words", pass: details.length === 0, details };
}

/** At most two short sentences plus a question; one question per message. */
export function checkReplyShape(turns: SimTurn[]): CheckResult {
  const details: string[] = [];
  turns.forEach((t, i) => {
    if (t.role !== "interviewer") return;
    if (questionCount(t.text) > 1) details.push(`turn ${i + 1}: ${questionCount(t.text)} questions`);
    if (SHAPE_EXEMPT.has(String(t.meta?.decision ?? ""))) return;
    const own = sentences(ownPart(t));
    const statements = own.filter((s) => !s.endsWith("?"));
    if (statements.length > 2) details.push(`turn ${i + 1}: ${statements.length} sentences before the question`);
    const long = statements.find((s) => s.split(/\s+/).length > SHORT_SENTENCE_WORDS);
    if (long) details.push(`turn ${i + 1}: a long sentence (${long.split(/\s+/).length} words)`);
  });
  return { name: "at most two short sentences plus a question", pass: details.length === 0, details };
}

export function checkFollowUpsReference(turns: SimTurn[]): CheckResult {
  const details: string[] = [];
  turns.forEach((t, i) => {
    if (t.role !== "interviewer" || !FOLLOW_UP_DECISIONS.has(String(t.meta?.decision ?? ""))) return;
    const before = turns.slice(0, i).filter((c) => c.role === "candidate");
    const sameQuestion = before.filter((c) => c.questionId === t.questionId);
    const theirs = contentStems((sameQuestion.length ? sameQuestion : before).map((c) => c.text).join(" "));
    const shared = [...contentStems(ownPart(t))].filter((w) => theirs.has(w));
    if (shared.length === 0) details.push(`turn ${i + 1} (${t.meta?.decision}): shares no content word with the answer`);
  });
  return { name: "follow-ups reference the candidate's content", pass: details.length === 0, details };
}

export function checkComfortSpacing(turns: SimTurn[]): CheckResult {
  const order: string[] = [];
  const comfortAt: number[] = [];
  const details: string[] = [];
  turns.forEach((t, i) => {
    const q = t.questionId ?? "";
    if (!order.includes(q)) order.push(q);
    if (t.role === "interviewer" && t.meta?.decision === "comfort") {
      const at = order.indexOf(q);
      const last = comfortAt.at(-1);
      if (last !== undefined && at - last < 2) details.push(`turn ${i + 1}: comfort again ${at - last} question(s) after the last one`);
      comfortAt.push(at);
    }
  });
  return { name: "comfort at most once per two questions", pass: details.length === 0, details: [`${comfortAt.length} comfort move(s)`, ...details] };
}

export function checkRepairsRephrase(turns: SimTurn[]): CheckResult {
  const details: string[] = [];
  let repairs = 0;
  turns.forEach((t, i) => {
    if (t.role !== "candidate" || classifyAnswer(t.text) !== "repeat") return;
    repairs += 1;
    const asked = turns.slice(0, i).findLast((x) => x.role === "interviewer");
    const reply = turns[i + 1];
    if (!asked || !reply || reply.role !== "interviewer") return void details.push(`turn ${i + 1}: no reply to the repair request`);
    if (norm(reply.text) === norm(asked.text)) return void details.push(`turn ${i + 2}: the same message again`);
    const lastQ = sentences(asked.text).findLast((s) => s.endsWith("?"));
    if (lastQ && sentences(reply.text).some((s) => norm(s) === norm(lastQ))) details.push(`turn ${i + 2}: the same question sentence again`);
  });
  return { name: "repair requests get a rephrase", pass: details.length === 0, details: [`${repairs} repair request(s)`, ...details] };
}

export function checkNoStacking(turns: SimTurn[]): CheckResult {
  const details: string[] = [];
  for (let i = 1; i < turns.length; i++) {
    if (turns[i].role === "interviewer" && turns[i - 1].role === "interviewer") details.push(`turns ${i}-${i + 1}: two interviewer messages in a row`);
  }
  return { name: "no stacked messages", pass: details.length === 0, details };
}

export function checkCoverage(t: SimTranscript): CheckResult {
  const pass = t.status === "completed" && t.coreAsked >= MIN_CORE_COVERAGE;
  return { name: `core coverage (completed, >= ${MIN_CORE_COVERAGE} core questions)`, pass, details: [`status ${t.status}, ${t.coreAsked} core questions asked`] };
}

export function checkTimeFits(t: SimTranscript): CheckResult {
  const n = t.turns.filter((x) => x.role === "interviewer").length;
  const minutes = t.simulatedMs / 60_000;
  return {
    name: "fits the time target",
    pass: t.simulatedMs <= TIME_TARGET_MS && n <= MAX_INTERVIEWER_TURNS,
    details: [`${minutes.toFixed(1)} simulated minutes, ${n} interviewer messages`],
  };
}

export function runChecks(t: SimTranscript): CheckResult[] {
  return [
    checkNoRepeatedPhrase(t.turns),
    checkNoBannedWords(t.turns),
    checkReplyShape(t.turns),
    checkFollowUpsReference(t.turns),
    checkComfortSpacing(t.turns),
    checkRepairsRephrase(t.turns),
    checkNoStacking(t.turns),
    checkCoverage(t),
    checkTimeFits(t),
  ];
}
