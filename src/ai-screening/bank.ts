/**
 * Question bank: one JSON file per track in ./data, validated on load.
 * Static imports keep it bundler-safe (no runtime file system access).
 */
import { z } from "zod";
import backend from "./data/backend.json";
import behavioral from "./data/behavioral.json";
import devops from "./data/devops.json";
import dsa from "./data/dsa.json";
import frontend from "./data/frontend.json";
import fullstack from "./data/fullstack.json";
import resume from "./data/resume.json";
import { LIMITS, sanitize } from "./guard";
import { sha256 } from "./prompts/template";
import {
  QuestionSchema,
  RubricCriterionSchema,
  ScreeningError,
  TrackSchema,
  type Level,
  type Question,
  type Track,
} from "./types";

// Strict on purpose: a misspelled key (e.g. "enable") must fail, not be silently dropped.
const BankCriterionSchema = z.strictObject({ ...RubricCriterionSchema.shape, weight: z.number().positive() });
const BankQuestionSchema = z.strictObject({ ...QuestionSchema.shape, rubric: z.array(BankCriterionSchema).min(1) });

/** Shape of one file in ./data. */
export const TrackFileSchema = z.strictObject({
  track: z.strictObject(TrackSchema.shape),
  questions: z.array(BankQuestionSchema),
});

export interface BankSource {
  /** File name, used in error messages. */
  file: string;
  data: unknown;
}

export interface QuestionBank {
  tracks: Track[];
  questions: Question[];
}

/** Every data file, in the order tracks are listed. Add new track files here. */
const SOURCES: BankSource[] = [
  { file: "frontend.json", data: frontend },
  { file: "backend.json", data: backend },
  { file: "fullstack.json", data: fullstack },
  { file: "behavioral.json", data: behavioral },
  { file: "resume.json", data: resume },
  { file: "devops.json", data: devops },
  { file: "dsa.json", data: dsa },
];

const PLACEHOLDER = /\{\{(claim|project)\}\}/g;
const BRACES = /\{\{|\}\}/;

/** Read and validate the whole bank. Throws ScreeningError("invalid_input") naming the file and problem. */
export function loadBank(sources: BankSource[] = SOURCES): QuestionBank {
  const tracks: Track[] = [];
  const questions: Question[] = [];
  const trackFiles = new Map<string, string>();
  const questionFiles = new Map<string, string>();

  for (const { file, data } of sources) {
    const parsed = TrackFileSchema.safeParse(data);
    if (!parsed.success) {
      const problems = parsed.error.issues
        .slice(0, 6)
        .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
        .join("; ");
      throw bankError(file, problems);
    }
    const { track } = parsed.data;
    const otherTrackFile = trackFiles.get(track.id);
    if (otherTrackFile) throw bankError(file, `duplicate track id "${track.id}" (also in ${otherTrackFile})`);
    trackFiles.set(track.id, file);
    tracks.push(track);

    for (const q of parsed.data.questions) {
      const otherFile = questionFiles.get(q.id);
      if (otherFile) throw bankError(file, `duplicate question id "${q.id}" (also in ${otherFile})`);
      questionFiles.set(q.id, file);
      const problem = questionProblem(q, track.id);
      if (problem) throw bankError(file, `question "${q.id}": ${problem}`);
      questions.push(q);
    }
  }
  return { tracks, questions };
}

/** Rules zod cannot express on its own. */
function questionProblem(q: Question, trackId: string): string | undefined {
  if (q.trackId !== trackId) return `trackId "${q.trackId}" does not match the file's track "${trackId}"`;

  // The scorer matches criteria by name, ignoring case.
  const names = q.rubric.map((r) => r.criterion.trim().toLowerCase());
  if (new Set(names).size !== names.length) return "rubric criterion names must be unique";
  if (q.rubric.some((r) => BRACES.test(r.criterion))) return "criterion names cannot contain placeholders";

  const texts = templateTexts(q);
  if (!q.requiresResume) {
    return texts.some((t) => BRACES.test(t)) ? "placeholders are only allowed when requiresResume is true" : undefined;
  }
  if (!q.text.match(PLACEHOLDER)) return "requiresResume is true but the text has no {{claim}} or {{project}}";
  if (texts.some((t) => BRACES.test(t.replace(PLACEHOLDER, "")))) {
    return "unknown or malformed placeholder (only {{claim}} and {{project}} are supported)";
  }
  return undefined;
}

function templateTexts(q: Question): string[] {
  return [q.text, ...q.keyPoints, ...q.followUps, ...q.rubric.map((r) => r.description)];
}

function bankError(file: string, problem: string): ScreeningError {
  return new ScreeningError("invalid_input", `Invalid question bank file "${file}": ${problem}`, { details: problem });
}

let cached: QuestionBank | undefined;
function defaultBank(): QuestionBank {
  return (cached ??= loadBank());
}

/** The track with this id (enabled or not), or undefined. */
export function getTrack(id: string): Track | undefined {
  const track = defaultBank().tracks.find((t) => t.id === id);
  return track && { ...track };
}

/** Enabled tracks; pass `includeDisabled` to get all of them. */
export function listTracks(options: { includeDisabled?: boolean } = {}): Track[] {
  return defaultBank()
    .tracks.filter((t) => options.includeDisabled || t.enabled)
    .map((t) => ({ ...t }));
}

/** All questions of one track and level, in file order. Throws for an unknown track. */
export function getQuestions(trackId: string, level: Level): Question[] {
  if (!getTrack(trackId)) throw new ScreeningError("invalid_input", `Unknown track "${trackId}"`);
  return structuredClone(defaultBank().questions.filter((q) => q.trackId === trackId && q.level === level));
}

/** One question by id (a copy), or undefined. Resume templates come back unfilled. */
export function getQuestionById(id: string): Question | undefined {
  const question = defaultBank().questions.find((q) => q.id === id);
  return question && structuredClone(question);
}

/**
 * Up to `count` questions in a pseudo-random order that depends only on `seed` and the question ids,
 * so the same seed always gives the same pick. Returns fewer when the level has fewer questions.
 */
export function pickQuestions(trackId: string, level: Level, count: number, seed: string | number): Question[] {
  if (!Number.isInteger(count) || count < 0) {
    throw new ScreeningError("invalid_input", `count must be a non-negative integer, got ${count}`);
  }
  return getQuestions(trackId, level)
    .map((question) => ({ question, key: sha256(JSON.stringify([String(seed), question.id])) }))
    .sort((a, b) => (a.key < b.key ? -1 : 1))
    .slice(0, count)
    .map((x) => x.question);
}

/** Longest claim or project phrase placed into a question. */
export const RESUME_VALUE_CHARS = 200;

export interface ResumeValues {
  claim?: string;
  project?: string;
}

/**
 * Fill {{claim}} / {{project}} in a resume template and return a new question.
 * Throws when a placeholder used by the template has no value.
 *
 * Values come from a resume, so they are untrusted: they are flattened to one short line without
 * braces, double quotes or markup tags. That limits, but does not remove, prompt injection risk,
 * because question text is sent outside the <candidate_data> delimiters.
 */
export function fillResumeTemplate(question: Question, values: ResumeValues): Question {
  const clean = { claim: cleanResumeValue(values.claim), project: cleanResumeValue(values.project) };
  const fill = (text: string) =>
    text.replace(PLACEHOLDER, (_match, name: keyof ResumeValues) => {
      const value = clean[name];
      if (!value) throw new ScreeningError("invalid_input", `Question "${question.id}" needs a value for {{${name}}}`);
      return value;
    });

  const filled: Question = {
    ...question,
    text: fill(question.text),
    rubric: question.rubric.map((r) => ({ ...r, description: fill(r.description) })),
    keyPoints: question.keyPoints.map(fill),
    followUps: question.followUps.map(fill),
  };
  if (templateTexts(filled).some((t) => BRACES.test(t))) {
    throw new ScreeningError("invalid_input", `Question "${question.id}" has an unsupported placeholder`);
  }
  return filled;
}

function cleanResumeValue(value: string | undefined): string {
  return sanitize(value ?? "", LIMITS.resumeChars)
    .text.replace(/<[/!]?[a-z][^<>]*>/gi, " ") // tags; "< 200 ms" survives
    .replace(/[{}]/g, "")
    .replace(/["“”]/g, "'")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, RESUME_VALUE_CHARS)
    .trim()
    .replace(/[.,;:]+$/, "");
}
