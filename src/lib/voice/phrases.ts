// Fixed lines the interviewer's voice says outside the interview messages. NO IMPORTS (read by
// `npm run voice:build`). Every line here is pre-generated as a clip.

/** Played by the sound check (the click that plays it also unlocks audio). */
export const SOUND_CHECK_LINE = "Hi, this is how I'll sound during the interview. If you can hear me clearly, you're all set.";

/** Said while an answer is being retried. Shown as text too ("One moment…"). */
export const ONE_MOMENT_LINE = "One moment.";

/** Said once per question after a long silence while listening, then the interviewer waits. */
export const STILL_THERE_LINE = "Are you still there?";

/**
 * Neutral acknowledgements beyond the ones in the interview messages (messages.ts ACKS). With those
 * eight, there are ten. Clips only; the server picks from ACKS.
 */
export const EXTRA_ACKS = ["Thanks.", "Okay, thank you."];

export const VOICE_PHRASES = [SOUND_CHECK_LINE, ONE_MOMENT_LINE, STILL_THERE_LINE, ...EXTRA_ACKS];
