// Pure helpers for the interview flow: answer classification and the fixed interviewer messages.
// Messages follow the candidate experience rules: neutral, no judgment, no quoting back.

export const QUESTIONS_PER_INTERVIEW = 3;
/** Answers with fewer words than this get one re-ask per question. */
export const MIN_ANSWER_WORDS = 3;
/** Clarification requests are short; longer text is treated as an answer. */
const MAX_CLARIFICATION_WORDS = 12;
/** Inactive interviews older than this are marked abandoned. */
export const ABANDON_AFTER_MS = 72 * 60 * 60 * 1000;

export type AnswerClass = "repeat" | "moment" | "short" | "answer";

const REPEAT =
  /\b(repeat|say (that|it) again|rephrase|reword|what was the question|what('| i)s the question|didn'?t (catch|hear|get|understand) (that|it|the question)|come again|pardon)\b/i;
const MOMENT =
  /\b(give me (a|one) (moment|minute|min|second|sec)|(one|a|just a) (moment|minute|min|second|sec)|let me think|need (a|some) (moment|minute|time|second)|hold on|bear with me|wait a (moment|minute|second|sec))\b/i;

export function wordCount(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

export function classifyAnswer(text: string): AnswerClass {
  const words = wordCount(text);
  if (words > 0 && words <= MAX_CLARIFICATION_WORDS) {
    if (REPEAT.test(text)) return "repeat";
    if (MOMENT.test(text)) return "moment";
  }
  if (words < MIN_ANSWER_WORDS) return "short";
  return "answer";
}

const ACKS = ["Thank you.", "Got it, thanks.", "Thanks for walking me through that.", "Understood, thank you."];

/** Neutral acknowledgement, varied by question index. */
export function acknowledgement(index: number): string {
  return ACKS[Math.abs(index) % ACKS.length];
}

export function introMessage(total: number, firstQuestion: string): string {
  return `Hi, I'm an AI interviewer. I'll ask you ${total} question${total === 1 ? "" : "s"} today. There's no timer, so take your time and answer in your own words.\n\nFirst question: ${firstQuestion}`;
}

export function nextQuestionMessage(index: number, question: string): string {
  return `${acknowledgement(index)}\n\nNext question: ${question}`;
}

export const CLOSING_TEXT = "That's the end of the interview. Thank you, the team will be in touch.";

export function closingMessage(index: number): string {
  return `${acknowledgement(index)} ${CLOSING_TEXT}`;
}

export function repeatMessage(prompt: string): string {
  return `Of course. ${prompt}`;
}

export function momentMessage(prompt: string): string {
  return `Of course, take your time. Whenever you're ready:\n\n${prompt}`;
}

export function reaskMessage(prompt: string): string {
  return `Take your time. Could you share a little more detail, in your own words?\n\n${prompt}`;
}

export function followUpFallbackMessage(followUp: string): string {
  return `Thanks. ${followUp}`;
}
