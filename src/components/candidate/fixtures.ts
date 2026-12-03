// Made-up data for the dev-only candidate preview and tests. No real people.
import type { CandidateTurn } from "@/components/api";

export const FIXTURE_CANDIDATE = { name: "Avery Example", email: "avery@example.test", image: null };

export const FIXTURE_INTRO: CandidateTurn = {
  interviewId: "00000000-0000-4000-8000-00000000f001",
  status: "in_progress",
  message:
    "Hi, I'm an AI interviewer, and I'll be running this conversation. To start, which tech stack do you mainly work with, and what have you built recently?",
  progress: { current: 0, total: 8 },
  done: false,
};

export const FIXTURE_QUESTION: CandidateTurn = {
  ...FIXTURE_INTRO,
  message:
    "Say a product page loads slowly on mid-range phones. How would you find out where the time goes, and what would you look at first?",
  progress: { current: 3, total: 8 },
};

/** A follow-up: rendered exactly like any other message (never labelled as a follow-up). */
export const FIXTURE_FOLLOW_UP: CandidateTurn = {
  ...FIXTURE_QUESTION,
  message: "You mentioned the main thread being busy. How would you tell whether that comes from your own code or a third-party script?",
};

export const FIXTURE_DRAFT =
  "I'd start with a field trace from a real mid-range device, then look at the main thread in the performance panel to see long tasks around first input.";

/**
 * Admin-only data, as if an API response leaked it next to the candidate fields. The candidate room
 * must never render any of it; tests pass this through the room and assert none of it appears.
 */
export const FIXTURE_HIDDEN = {
  transcript: [
    { role: "interviewer", text: "HIDDEN-TRANSCRIPT-QUESTION about caching layers" },
    { role: "candidate", text: "HIDDEN-TRANSCRIPT-ANSWER mentioning a CDN" },
  ],
  scores: { overall: 73, perCriterion: [{ criterion: "HIDDEN-RUBRIC-CRITERION depth", score: 3 }] },
  flags: [{ type: "possible_external_assist", note: "HIDDEN-FLAG-NOTE" }],
  signals: { focusLostCount: 4, pasteCount: 2, note: "HIDDEN-SIGNAL-NOTE" },
  rubric: [{ criterion: "HIDDEN-RUBRIC-CRITERION depth", description: "HIDDEN-RUBRIC-DESCRIPTION", weight: 2 }],
  profile: { summary: "HIDDEN-PROFILE-SUMMARY" },
} as const;

/** Every string a candidate must never see, from FIXTURE_HIDDEN. */
export const HIDDEN_STRINGS = [
  "HIDDEN-TRANSCRIPT-QUESTION",
  "HIDDEN-TRANSCRIPT-ANSWER",
  "HIDDEN-RUBRIC-CRITERION",
  "HIDDEN-RUBRIC-DESCRIPTION",
  "HIDDEN-FLAG-NOTE",
  "HIDDEN-SIGNAL-NOTE",
  "HIDDEN-PROFILE-SUMMARY",
  "possible_external_assist",
];
