// Fixed interviewer messages (no LLM). Neutral, no judgment, no quoting back. Each message is ONE
// utterance: a repair or re-ask replaces the previous message, it never stacks on top of it.
// NO IMPORTS on purpose: `npm run voice:build` (scripts/voice-build.mjs) imports this file directly
// with Node's type stripping to pre-generate the interviewer's audio for every fixed sentence. After
// editing any text here, run `npm run voice:build` so the clips stay in sync.

/** Short bridges used when the interviewer moves to the next question without a model-written one. */
export const BRIDGES = [
  "Okay, let's move on.",
  "Let's switch gears.",
  "Alright, on to something different.",
  "Let's look at another area.",
  "Here's the next one.",
  "Let's change topics.",
  "Right, let's try a different area.",
  "Let's keep going.",
];

/** A bridge, varied by question index. */
export function bridge(index: number): string {
  return BRIDGES[Math.abs(index) % BRIDGES.length];
}

/** Kept for older callers and the clip build: the same neutral lines. */
export const ACKS = BRIDGES;
export const acknowledgement = bridge;

/**
 * The opening: a warm hello, honest that it is an AI, one line on how the session works, then an
 * easy first question about their background and stack.
 */
export const INTRO_TEXT =
  "Hi, I'm an AI interviewer, and this is a relaxed conversation about how you work, with no trick questions. It takes about thirty to forty-five minutes, and you can ask me to repeat anything. To start, what do you mainly work with these days, and what have you built recently?";

/** Used only when the model is unavailable during the intro. */
export const INTRO_FOLLOWUP_TEXT = "Tell me a little more about something you built recently. Which part of it was yours?";

/** The bridge into the first scored question when the model did not write one. */
export const CORE_START_BRIDGE = "Let's get into some specifics.";

export function coreStartMessage(firstQuestion: string, lead: string = CORE_START_BRIDGE): string {
  return `${lead} ${firstQuestion}`.trim();
}

export function nextQuestionMessage(index: number, question: string, lead?: string): string {
  return `${lead ?? bridge(index)} ${question}`.trim();
}

/** Used when a question ran past its soft cap. Says nothing about time. Varied (never the same line twice in a row). */
export const WRAP_UP_BRIDGES = [
  "Let's leave that one there.",
  "I'll stop us there so we can cover the rest.",
  "Let me pause you there and move us along.",
  "That gives me enough on that one.",
];
export const WRAP_UP_BRIDGE = WRAP_UP_BRIDGES[0];

export function wrapUpBridge(n: number): string {
  return WRAP_UP_BRIDGES[Math.abs(n) % WRAP_UP_BRIDGES.length];
}

export function wrapUpMessage(question: string, n = 0): string {
  return `${wrapUpBridge(n)} ${question}`.trim();
}

/** After the last scored question: the candidate's turn to ask. */
export const CANDIDATE_QUESTIONS_TEXT = "That's all my questions. Is there anything you'd like to ask me?";

export const CLOSING_TEXT = "Thanks for taking the time today. A person on the team will review this conversation and be in touch about next steps.";

export function closingMessage(lead?: string): string {
  return lead ? `${lead} ${CLOSING_TEXT}` : CLOSING_TEXT;
}

/** Shown when an idle interview was abandoned. Calm, no blame. */
export const ENDED_TEXT = "This session has ended. Thank you.";

/** "Give me a moment": then the interviewer waits quietly. */
export const MOMENT_TEXT = "Sure, take your time.";

/** Typing mode keeps the prompt on screen, so the moment line carries it in the same single message. */
export function momentMessage(prompt: string, voice = true): string {
  return voice ? MOMENT_TEXT : `${MOMENT_TEXT} ${prompt}`;
}

/** Spoken answer that came through empty or garbled. Never mentions transcription. */
export const DIDNT_CATCH = ["Sorry, I didn't catch that. Could you say it once more?", "Sorry, I missed that. Could you say it again?"];

export function didntCatchMessage(n: number): string {
  return DIDNT_CATCH[Math.abs(n) % DIDNT_CATCH.length];
}

/** An empty typed answer: one gentle line with the prompt (typing mode shows a single message). */
export function typedEmptyMessage(prompt: string): string {
  return `No rush. ${prompt}`;
}

/**
 * Spoken before a rephrased question ("can you repeat that?"), varied so it never repeats twice in a row.
 * Said before the model answers (no wait), so it promises nothing: if the model is unavailable the
 * question itself follows, and "let me put it another way" would then be untrue (found by the simulation).
 */
export const REPHRASE_OPENERS = ["Sure.", "Of course.", "No problem.", "Sure thing."];

export function rephraseOpener(n: number): string {
  return REPHRASE_OPENERS[Math.abs(n) % REPHRASE_OPENERS.length];
}

/** The rephrase when the model is unavailable: the opener, then the prompt itself. */
export function repeatMessage(prompt: string, n = 0): string {
  return `${rephraseOpener(n)} ${prompt}`;
}

/** Fallback follow-up from the bank (spoken as it is). */
export function followUpFallbackMessage(followUp: string): string {
  return followUp;
}

export const CLARIFY_FALLBACK_TEXT = "Any reasonable assumption is fine, as long as you say it out loud. Go ahead whenever you're ready.";

export function clarifyFallbackMessage(): string {
  return CLARIFY_FALLBACK_TEXT;
}

/** Older name, kept for callers: a re-ask is now a single gentle line plus the prompt. */
export function reaskMessage(prompt: string): string {
  return typedEmptyMessage(prompt);
}

/** The calm boundary after a hostile message (the model may word it; this is the fixed version). */
export const BOUNDARY_TEXT = "Let's keep this respectful.";

/** After answering one of the candidate's questions in the closing. */
export const ANYTHING_ELSE_TEXT = "Is there anything else you'd like to ask?";

/** A question about the team, the company or the role that only the hiring team can answer. */
export const HIRING_TEAM_TEXT = "I don't have details on that, but the hiring team can tell you more.";

/** A second hostile turn ends the session calmly. */
export const BOUNDARY_END_TEXT = "Let's end the conversation here. Thank you for your time.";

/** Signs of real distress: stop kindly. */
export const PAUSE_END_TEXT = "Let's stop here for today. You're welcome to come back to this later, whenever you're ready.";
