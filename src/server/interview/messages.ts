// Fixed interviewer messages (no LLM). Neutral, no judgment, no quoting back, never any mention of
// time limits. NO IMPORTS on purpose: `npm run voice:build` (scripts/voice-build.mjs) imports this
// file directly with Node's type stripping to pre-generate the interviewer's audio for every fixed
// sentence. After editing any text here, run `npm run voice:build` so the clips stay in sync.

export const ACKS = [
  "Thank you.",
  "Got it, thanks.",
  "Thanks for walking me through that.",
  "Understood, thank you.",
  "Okay, that helps.",
  "Thanks, that's useful.",
  "Alright, thank you.",
  "I appreciate the detail.",
];

/** Neutral acknowledgement, varied by question index. */
export function acknowledgement(index: number): string {
  return ACKS[Math.abs(index) % ACKS.length];
}

export const INTRO_TEXT =
  "Hi, I'm an AI interviewer, and I'll be running this conversation. To start, which tech stack do you mainly work with, and what have you built recently?";

export const INTRO_FOLLOWUP_TEXT =
  "Thanks. Could you tell me a little more about something you built recently: what it does, and which part of it was yours?";

export function coreStartMessage(firstQuestion: string): string {
  return `Thanks, that's helpful context. Let's get into the questions.\n\nFirst question: ${firstQuestion}`;
}

export function nextQuestionMessage(index: number, question: string): string {
  return `${acknowledgement(index)}\n\nNext question: ${question}`;
}

/** Used when a question ran past its soft cap. Says nothing about time. */
export function wrapUpMessage(question: string): string {
  return `Thanks, let's leave that one there and move on.\n\nNext question: ${question}`;
}

export const CLOSING_TEXT = "That's the end of the interview. Thank you, the team will be in touch.";

export function closingMessage(index: number): string {
  return `${acknowledgement(index)} ${CLOSING_TEXT}`;
}

/** Shown when an idle interview was abandoned. Calm, no blame. */
export const ENDED_TEXT = "This session has ended. Thank you.";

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

export function clarifyFallbackMessage(prompt: string): string {
  return `Good question. Any reasonable assumption is fine, as long as you say it out loud.\n\n${prompt}`;
}
