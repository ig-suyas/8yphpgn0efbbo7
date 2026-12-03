// The avatar's facial expressions. Only friendly, neutral-to-positive faces exist, on purpose:
// the interviewer never frowns, disapproves, looks concerned or surprised. Expressions are chosen by
// the interviewer's state only, never by anything about the candidate's answer.
// A test enumerates this set and fails if a negative expression (or a negative parameter) is added.
import type { InterviewerState } from "./types";

export const EXPRESSIONS = ["neutral", "warm", "curious", "thoughtful"] as const;
export type Expression = (typeof EXPRESSIONS)[number];

/** Face parameters. Every range starts at 0 and only goes in the friendly direction. */
export interface FaceParams {
  /** 0..1 mouth corners up. Never below 0 (no down-turned mouth). */
  smile: number;
  /** 0..1 both brows lifted. Never below 0 (no lowered, knitted brows). */
  browRaise: number;
  /** 0..1 one brow a little higher than the other (thinking). */
  browAsym: number;
  /** 0..0.4 lower lids lift a little with a smile. Never widened eyes (no surprise). */
  eyeSquint: number;
}

export const EXPRESSION_FACE: Readonly<Record<Expression, Readonly<FaceParams>>> = {
  neutral: { smile: 0.35, browRaise: 0.05, browAsym: 0, eyeSquint: 0.08 },
  warm: { smile: 1, browRaise: 0.2, browAsym: 0, eyeSquint: 0.36 },
  curious: { smile: 0.4, browRaise: 0.85, browAsym: 0.25, eyeSquint: 0 },
  thoughtful: { smile: 0.2, browRaise: 0.35, browAsym: 0.9, eyeSquint: 0.12 },
};

/** Parameter limits shared by the renderer (it clamps to these) and the tests. */
export const FACE_LIMITS: Readonly<Record<keyof FaceParams, readonly [number, number]>> = {
  smile: [0, 1],
  browRaise: [0, 1],
  browAsym: [0, 1],
  eyeSquint: [0, 0.4],
};

const STATE_EXPRESSION: Readonly<Record<InterviewerState, Expression>> = {
  idle: "neutral",
  listening: "curious",
  thinking: "thoughtful",
  speaking: "warm",
};

export function expressionForState(state: InterviewerState): Expression {
  return STATE_EXPRESSION[state];
}

export function isExpression(v: unknown): v is Expression {
  return typeof v === "string" && (EXPRESSIONS as readonly string[]).includes(v);
}
