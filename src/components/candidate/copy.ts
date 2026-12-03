// Candidate-facing copy shared by server and client components (kept out of "use client" modules).

export const LEVELS = [
  { id: "intern", label: "Intern" },
  { id: "junior", label: "Junior" },
  { id: "mid", label: "Mid-level" },
  { id: "senior", label: "Senior" },
] as const;
export type LevelId = (typeof LEVELS)[number]["id"];

export interface TrackOption {
  id: string;
  title: string;
  description: string;
}

/** Candidate-facing names and one-liners (the bank's own descriptions are written for reviewers). */
export const TRACK_COPY: Record<string, { title: string; line: string }> = {
  frontend: { title: "Front-end", line: "Browsers, interface architecture, accessibility and performance." },
  backend: { title: "Back-end", line: "APIs, data, correctness and keeping services reliable." },
  fullstack: { title: "Full-stack", line: "Features that cross the interface, the server and the database." },
  behavioral: { title: "Behavioral", line: "Real situations from your past work and what you took from them." },
  resume: { title: "Resume-based", line: "Questions built from the resume text you paste in." },
  devops: { title: "DevOps", line: "Pipelines, infrastructure, observability and incidents." },
};

export const trackTitle = (t: TrackOption) => TRACK_COPY[t.id]?.title ?? t.title;
export const trackLine = (t: TrackOption) => TRACK_COPY[t.id]?.line ?? t.description;

/** How voice answers are handled (phase 8). Shown on /sign-in and /start. */
export const VOICE_LINE = "If you answer out loud, your voice is turned into text for the reviewer and the audio is not saved. Typing is always available.";

/** The only mention of integrity recording a candidate ever sees (HANDOFF candidate rules). */
export const FAIRNESS_LINE = "To keep this fair, the page records when it loses focus and when text is pasted. Only the review team sees this.";
