import { z } from "zod";
import type { LlmClient } from "./llm/LlmClient";
import { MEMORY_PROMPT, buildMemoryMessages, memoryRepairMessage } from "./prompts/memory";
import { LIMITS, detectInjection, sanitize, trimTranscript } from "./guard";
import { callValidated, validateWith } from "./json";
import type { Question, TranscriptTurn, Usage } from "./types";

export const MEMORY_NOTE_CHARS = 280;

const MemoryOutputSchema = z.object({ note: z.string().trim().min(1).max(600) });

export interface WriteMemoryNoteInput {
  llm: LlmClient;
  /** Use the chat model (GROQ_MODEL_CHAT). */
  model: string;
  question: Pick<Question, "text">;
  /** Turns of the finished question (no clarification exchanges). */
  transcript: TranscriptTurn[];
  signal?: AbortSignal;
}

export interface WriteMemoryNoteResult {
  note: string;
  usage: Usage;
  promptVersion: string;
  promptHash: string;
}

/**
 * Hidden 1 to 2 line note on what the candidate said and showed for one finished question.
 * One call, temperature 0, no repair. Throws on invalid output or LLM errors; callers skip the note.
 */
export async function writeMemoryNote(input: WriteMemoryNoteInput): Promise<WriteMemoryNoteResult> {
  const transcript = trimTranscript(
    input.transcript.map((t) => ({ ...t, text: sanitize(t.text, t.role === "candidate" ? LIMITS.answerChars : LIMITS.questionChars).text })),
  );
  const res = await callValidated({
    llm: input.llm,
    request: {
      model: input.model,
      messages: buildMemoryMessages(sanitize(input.question.text, LIMITS.questionChars).text, transcript),
      json: true,
      temperature: 0,
      maxTokens: 200,
      signal: input.signal,
    },
    validate: (text) => validateWith(MemoryOutputSchema, text),
    repairMessage: memoryRepairMessage,
    maxRepairs: 0,
  });
  let note = sanitize(res.value.note, 600).text.replace(/[<>{}]/g, "").split("\n").slice(0, 2).join(" ").replace(/\s+/g, " ").trim();
  if (note.length > MEMORY_NOTE_CHARS) note = `${note.slice(0, MEMORY_NOTE_CHARS).trimEnd()}…`;
  // A note that carries injection-like text is dropped rather than passed on to the interviewer.
  if (detectInjection(note).length) note = "";
  return { note, usage: res.usage, promptVersion: MEMORY_PROMPT.version, promptHash: MEMORY_PROMPT.hash };
}
