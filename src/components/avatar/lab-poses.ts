// DEV ONLY: the avatar poses shown in /dev/candidate-preview?view=avatar&pose=<id> (visual QA).
import type { AvatarConfig } from "./config";
import type { AvatarDebug, InterviewerState } from "./logic/types";

export interface LabPose {
  id: string;
  label: string;
  state: InterviewerState;
  /** Applied only when the preview is frozen (?freeze=1), except where `always` is set. */
  debug?: AvatarDebug & { reducedMotion?: boolean };
  config?: Partial<AvatarConfig>;
}

const SPEECH = "Thanks for that. Could you walk me through a project you are proud of, and what you would do differently today?";

export const LAB_SPEECH = SPEECH;

export const LAB_POSES: LabPose[] = [
  { id: "idle", label: "Idle", state: "idle", debug: { t: 4 } },
  { id: "listening", label: "Listening", state: "listening", debug: { t: 0.5 } },
  { id: "thinking", label: "Thinking", state: "thinking", debug: { t: 2 } },
  { id: "speaking", label: "Speaking (text rhythm)", state: "speaking", debug: { t: 1.9 } },
  { id: "mouth-0", label: "Speaking, mouth 0", state: "speaking", debug: { t: 2, mouth: 0, gesture: "rest" } },
  { id: "mouth-35", label: "Speaking, mouth 0.35", state: "speaking", debug: { t: 2, mouth: 0.35, gesture: "rest" } },
  { id: "mouth-70", label: "Speaking, mouth 0.7", state: "speaking", debug: { t: 2, mouth: 0.7, gesture: "rest" } },
  { id: "mouth-100", label: "Speaking, mouth 1", state: "speaking", debug: { t: 2, mouth: 1, gesture: "rest" } },
  { id: "gesture-rest", label: "Gesture: rest", state: "speaking", debug: { t: 2, mouth: 0.3, gesture: "rest" } },
  { id: "gesture-open_palm", label: "Gesture: open palm", state: "speaking", debug: { t: 2, mouth: 0.3, gesture: "open_palm" } },
  { id: "gesture-emphasis", label: "Gesture: emphasis", state: "speaking", debug: { t: 2, mouth: 0.3, gesture: "emphasis" } },
  { id: "expr-neutral", label: "Expression: neutral", state: "idle", debug: { t: 4, expression: "neutral" } },
  { id: "expr-warm", label: "Expression: warm smile", state: "idle", debug: { t: 4, expression: "warm" } },
  { id: "expr-curious", label: "Expression: curious", state: "idle", debug: { t: 4, expression: "curious" } },
  { id: "expr-thoughtful", label: "Expression: thoughtful", state: "idle", debug: { t: 4, expression: "thoughtful" } },
  { id: "blink", label: "Mid-blink", state: "idle", debug: { t: 4, blink: 0.6 } },
  { id: "reduced", label: "Reduced motion", state: "speaking", debug: { t: 2, reducedMotion: true } },
  { id: "hair-bun", label: "Config: bun", state: "idle", debug: { t: 4 }, config: { hairStyle: "bun" } },
  { id: "hair-ponytail", label: "Config: ponytail, deeper skin", state: "idle", debug: { t: 4 }, config: { hairStyle: "ponytail", skin: "#b9805b", hair: "#1f1612" } },
];

export function findLabPose(id: string | undefined): LabPose {
  return LAB_POSES.find((p) => p.id === id) ?? LAB_POSES[0];
}
