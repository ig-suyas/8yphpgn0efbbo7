// Voice preview state names (phase 8). A plain module: the dev preview page (a server component)
// needs the values, and a "use client" module only exports component references to the server.
export const VOICE_PREVIEW_STATES = [
  "soundcheck",
  "soundcheck-ready",
  "soundcheck-denied",
  "voice-speaking",
  "voice-captions",
  "voice-listening",
  "voice-thinking",
  "voice-nosignal",
  "voice-muted",
  "voice-lost",
  "voice-failed",
  "voice-unsupported",
] as const;

/** Static voice states for screenshots. */
export type VoicePreviewState = (typeof VOICE_PREVIEW_STATES)[number];
