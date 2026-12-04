// Barge-in: the candidate starts talking while the interviewer is speaking. Pure, injected clock.
//
// Echo cancellation removes most of the interviewer's voice from the mic, but not always (speakers,
// some browsers). So the mic must be clearly louder than the expected echo: above the barge-in level
// and above a share of the interviewer's own output level, sustained for bargeInMs.
import { VOICE_CONFIG } from "@/lib/voice/config";

export interface BargeInOptions {
  level: number;
  sustainMs: number;
  /** The mic must exceed this share of the current output level (residual echo guard). */
  echoShare: number;
}

export const DEFAULT_BARGE_IN: BargeInOptions = { level: VOICE_CONFIG.bargeInLevel, sustainMs: VOICE_CONFIG.bargeInMs, echoShare: VOICE_CONFIG.echoShare };

export interface BargeInDetector {
  reset(): void;
  /** True once, when the candidate has been talking over the interviewer long enough. */
  push(micLevel: number, outputLevel: number, now: number): boolean;
}

export function createBargeInDetector(options: Partial<BargeInOptions> = {}): BargeInDetector {
  const o = { ...DEFAULT_BARGE_IN, ...options };
  let since: number | null = null;
  let fired = false;
  return {
    reset() {
      since = null;
      fired = false;
    },
    push(mic, out, now) {
      if (fired) return false;
      const talking = mic >= o.level && mic >= out * o.echoShare;
      if (!talking) {
        since = null;
        return false;
      }
      since ??= now;
      if (now - since >= o.sustainMs) {
        fired = true;
        return true;
      }
      return false;
    },
  };
}
