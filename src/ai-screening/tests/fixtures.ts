// Fake data only.
import type { Question, Track, TranscriptTurn } from "../types";

export const track: Track = {
  id: "backend",
  title: "Back-end engineering",
  description: "APIs, data and services.",
  enabled: true,
};

export const question: Question = {
  id: "be-junior-001",
  trackId: "backend",
  level: "junior",
  text: "How would you design a REST endpoint that returns a paginated list of orders?",
  rubric: [
    { criterion: "API design", description: "RUBRIC_SECRET_DESIGN resource naming, verbs, status codes", weight: 2 },
    { criterion: "Pagination", description: "RUBRIC_SECRET_PAGINATION cursor or offset, limits", weight: 1 },
  ],
  keyPoints: ["KEYPOINT_SECRET use GET /orders", "KEYPOINT_SECRET cap page size"],
  followUps: ["FOLLOWUP_SECRET how would you sort?"],
  maxFollowUps: 2,
  requiresResume: false,
};

export const ANSWER =
  "I would expose GET /orders with a limit and a cursor parameter. The response returns the items plus a next cursor, and I would cap the limit at 100 so nobody can fetch everything at once.";

export function turns(...items: [TranscriptTurn["role"], string][]): TranscriptTurn[] {
  return items.map(([role, text], i) => ({ role, text, at: new Date(Date.UTC(2026, 0, 1, 10, 0, i)).toISOString() }));
}

export function scorerJson(
  criteria: { criterion: string; score: number; evidence: string[] }[],
  flags: { type: string; evidence: string; note: string }[] = [],
): string {
  return JSON.stringify({
    criteria: criteria.map((c) => ({ ...c, rationale: "test" })),
    strengths: ["Clear structure"],
    gaps: ["No sorting"],
    flags,
  });
}

/** One valid planQuestions item (as the model returns it). */
export function genQuestion(n: number, over: Record<string, unknown> = {}) {
  return {
    text: `In your fake parcel tracker, how would you handle scenario number ${n} when two updates arrive at once?`,
    rubric: [
      { criterion: "Reasoning", description: "Explains the trade-off", weight: 2 },
      { criterion: "Design", description: "Proposes a concrete design", weight: 2 },
      { criterion: "Failure handling", description: "Covers what goes wrong", weight: 1 },
    ],
    keyPoints: ["point one", "point two", "point three", "point four"],
    followUps: ["What would you log?", "How would you test it?"],
    ...over,
  };
}
