// Shared by the orb, the stage and the room (no "use client": plain values and types).
export type InterviewerState = "idle" | "listening" | "thinking" | "speaking";

export const STAGE_LABEL: Record<InterviewerState, string> = {
  idle: "Waiting",
  listening: "Listening",
  thinking: "Thinking",
  speaking: "Speaking",
};
