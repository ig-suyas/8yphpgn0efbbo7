// The candidate's optional self-view camera (phase 3B). Local only, by design:
// - the stream goes to one <video> element on this page and nowhere else;
// - no recording, no upload, no frame capture, no canvas, no analysis, no server call;
// - every track stops on turn off, Leave, interview end, unmount and page hide.
// This file and use-self-view.ts must never import networking or recording code (checked by a test).

export type CameraStatus = "off" | "starting" | "on" | "denied" | "unavailable" | "busy" | "lost";

/** Small and front-facing: it is only a mirror for the candidate. No audio (the mic has its own stream). */
export const CAMERA_CONSTRAINTS: MediaStreamConstraints = {
  audio: false,
  video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 24, max: 30 } },
};

/** What a getUserMedia failure means for the candidate. */
export function cameraErrorStatus(e: unknown): CameraStatus {
  const name = (e as { name?: string } | null)?.name ?? "";
  if (name === "NotAllowedError" || name === "SecurityError" || name === "PermissionDeniedError") return "denied";
  if (name === "NotReadableError" || name === "TrackStartError" || name === "AbortError") return "busy";
  return "unavailable";
}

/** Plain, calm lines. Never an error color; the interview never depends on the camera. */
export const CAMERA_COPY = {
  privacy: "Your camera is only shown to you. It is not recorded or sent anywhere.",
  denied: "Camera access is blocked in your browser. The interview works without it.",
  unavailable: "No camera was found. The interview works without it.",
  busy: "Your camera is in use by another app. The interview works without it.",
  lost: "The camera stopped. The interview carries on without it.",
} as const;

export function cameraNote(status: CameraStatus): string | null {
  return status === "denied" || status === "unavailable" || status === "busy" || status === "lost" ? CAMERA_COPY[status] : null;
}

export function stopStream(stream: MediaStream | null | undefined): void {
  for (const t of stream?.getTracks() ?? []) t.stop();
}

export const cameraSupported = (md: MediaDevices | undefined = globalThis.navigator?.mediaDevices): boolean =>
  typeof md?.getUserMedia === "function";
