// Fixed lines the interviewer's voice says outside the interview messages. NO IMPORTS (read by
// `npm run voice:build`). Every line here is pre-generated as a clip, loudness-normalized like the rest.

/** Played by the sound check (the click that plays it also unlocks audio). */
export const SOUND_CHECK_LINE = "Hi, this is how I'll sound during the interview. If you can hear me clearly, you're all set.";

/** Said while an answer is being retried. */
export const ONE_MOMENT_LINE = "One moment.";

/**
 * Instant acknowledgements played the moment the candidate stops talking, to cover the model's
 * thinking time the way a person says "mm-hm". Neutral: none of them signals judgement. Chosen so the
 * same one never plays twice in a row.
 */
export const BACKCHANNELS = ["Mm-hm.", "Okay.", "Right.", "I see.", "Got it.", "Alright.", "Sure.", "Okay, I see.", "Mm, okay."];

/** Said once, softly, after a long silence before the candidate starts answering. */
export const TAKE_YOUR_TIME_LINE = "Take your time.";

/** Said once after a much longer silence; then the interviewer waits. */
export const STILL_WITH_ME_LINE = "Still with me?";

/** Older name (phase 8). */
export const STILL_THERE_LINE = STILL_WITH_ME_LINE;

/** At the longest answer length, before the answer is sent and the reply follows. */
export const JUMP_IN_LINE = "Let me jump in there.";

/** A sentence could not be voiced in time (retried once): the words go on screen instead. */
export const ON_SCREEN_LINE = "I'll put that one on screen for you.";

/** The microphone keeps failing: typing becomes the main path. */
export const MIC_TROUBLE_LINE = "I can't seem to hear you. You can type your answers instead.";

/** Neutral acknowledgements from phase 8, kept as clips. */
export const EXTRA_ACKS = ["Thanks.", "Okay, thank you."];

export const VOICE_PHRASES = [
  SOUND_CHECK_LINE,
  ONE_MOMENT_LINE,
  ...BACKCHANNELS,
  TAKE_YOUR_TIME_LINE,
  STILL_WITH_ME_LINE,
  JUMP_IN_LINE,
  ON_SCREEN_LINE,
  MIC_TROUBLE_LINE,
  ...EXTRA_ACKS,
];

/** Pick the next backchannel: varied, never the same as the previous one. `r` is 0..1. */
export function pickBackchannel(previous: string | null, r: number): string {
  const options = BACKCHANNELS.filter((b) => b !== previous);
  return options[Math.min(options.length - 1, Math.floor(r * options.length))];
}
