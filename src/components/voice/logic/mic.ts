// Microphone state machine (pure). Every trouble state is calm: it explains, offers typing, and never
// fails the interview. The browser adapter (../browser/mic-input.ts) turns real events into MicEvents.

export type MicStatus =
  | "unsupported" // no getUserMedia / MediaRecorder / Web Audio, or not a secure page: typing only
  | "idle" // not asked yet
  | "requesting" // the browser's permission prompt is open
  | "ready" // granted and delivering sound
  | "denied" // the candidate or the browser blocked access
  | "no_device" // no input device, or it can't be opened (busy in another app)
  | "muted" // the track reports muted (OS or hardware mute)
  | "no_signal" // granted but (almost) silent for a while: "we can't hear you"
  | "lost"; // the device went away mid-interview

export type MicEvent =
  | { type: "request" }
  | { type: "granted" }
  | { type: "error"; error: unknown }
  | { type: "muted" }
  | { type: "unmuted" }
  | { type: "no_signal" }
  | { type: "signal" }
  | { type: "ended" }
  | { type: "reset" };

/** getUserMedia errors, by DOMException name. */
export function micErrorStatus(error: unknown): "denied" | "no_device" {
  const name = (error as { name?: string })?.name ?? "";
  if (name === "NotAllowedError" || name === "SecurityError" || name === "PermissionDeniedError") return "denied";
  return "no_device"; // NotFoundError, OverconstrainedError, NotReadableError (busy), AbortError, unknown
}

const ACTIVE: MicStatus[] = ["ready", "muted", "no_signal"];

export function micReducer(state: MicStatus, event: MicEvent): MicStatus {
  if (state === "unsupported") return state;
  switch (event.type) {
    case "reset":
      return "idle";
    case "request":
      return state === "requesting" || ACTIVE.includes(state) ? state : "requesting";
    case "granted":
      return state === "requesting" || state === "lost" || state === "idle" ? "ready" : state;
    case "error":
      return state === "requesting" ? micErrorStatus(event.error) : state;
    case "muted":
      return ACTIVE.includes(state) ? "muted" : state;
    case "unmuted":
      return state === "muted" ? "ready" : state;
    case "no_signal":
      return state === "ready" ? "no_signal" : state;
    case "signal":
      return state === "no_signal" ? "ready" : state;
    case "ended":
      return ACTIVE.includes(state) ? "lost" : state;
  }
}

/** The mic can record an answer (a muted or quiet mic still records; the notice explains). */
export const micUsable = (s: MicStatus) => ACTIVE.includes(s);

/** Trouble states that show a calm notice with a way to type instead. */
export const micTrouble = (s: MicStatus) => s === "denied" || s === "no_device" || s === "muted" || s === "no_signal" || s === "lost";

export interface VoiceSupportEnv {
  isSecureContext?: boolean;
  hasGetUserMedia: boolean;
  hasMediaRecorder: boolean;
  hasAudioContext: boolean;
}

export function voiceSupported(env: VoiceSupportEnv): boolean {
  return env.isSecureContext !== false && env.hasGetUserMedia && env.hasMediaRecorder && env.hasAudioContext;
}

/** Calm copy for each trouble state. No red, no blame. */
export const MIC_COPY: Record<"denied" | "no_device" | "muted" | "no_signal" | "lost" | "unsupported", { title: string; body: string }> = {
  denied: {
    title: "The microphone is turned off for this page.",
    body: "You can type your answers instead. To use your voice, allow the microphone in your browser's site settings (the icon beside the address), then try again.",
  },
  no_device: {
    title: "We couldn't find a microphone to use.",
    body: "If one is plugged in, it may be busy in another app. You can type your answers instead, or try again.",
  },
  muted: {
    title: "Your microphone seems to be muted.",
    body: "Check the mute switch on your headset or computer. You can also type this answer.",
  },
  no_signal: {
    title: "We can't hear you yet.",
    body: "Your microphone may be muted or set to a different input. You can keep talking, or type this answer instead.",
  },
  lost: {
    title: "Your microphone disconnected.",
    body: "Your interview is safe. Reconnect it and try again, or type this answer.",
  },
  unsupported: {
    title: "Voice answers aren't available in this browser.",
    body: "This interview uses typing instead. Everything else works the same.",
  },
};
