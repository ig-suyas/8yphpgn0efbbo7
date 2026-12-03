import type { z } from "zod";
import type { ChatMessage, ChatRequest, LlmClient } from "./llm/LlmClient";
import { ScreeningError, ZERO_USAGE, addUsage, type Usage } from "./types";

export type Validation<T> = { ok: true; value: T } | { ok: false; problems: string };

/** Parse a JSON object from model text, tolerating code fences and stray prose around it. */
export function parseJsonObject(text: string): Validation<unknown> {
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start === -1 || end <= start) return { ok: false, problems: "no JSON object found" };
  try {
    return { ok: true, value: JSON.parse(cleaned.slice(start, end + 1)) };
  } catch (e) {
    return { ok: false, problems: `invalid JSON (${(e as Error).message})` };
  }
}

/** JSON-parse then zod-validate, producing a short problem list for the repair message. */
export function validateWith<S extends z.ZodType>(schema: S, text: string): Validation<z.infer<S>> {
  const parsed = parseJsonObject(text);
  if (!parsed.ok) return parsed;
  const result = schema.safeParse(parsed.value);
  if (result.success) return { ok: true, value: result.data };
  const problems = result.error.issues
    .slice(0, 6)
    .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
    .join("; ");
  return { ok: false, problems };
}

export interface ValidatedCall<T> {
  value: T;
  usage: Usage;
  calls: number;
  /** Conversation including the accepted assistant reply, for follow-up turns. */
  messages: ChatMessage[];
}

/**
 * Call the model, validate, and on failure send up to `maxRepairs` repair messages.
 * Throws ScreeningError("invalid_output") when still invalid.
 */
export async function callValidated<T>(opts: {
  llm: LlmClient;
  request: ChatRequest;
  validate: (text: string) => Validation<T>;
  repairMessage: (problems: string) => string;
  maxRepairs?: number;
}): Promise<ValidatedCall<T>> {
  const maxRepairs = opts.maxRepairs ?? 1;
  let messages = [...opts.request.messages];
  let usage = ZERO_USAGE;
  let problems = "";

  for (let attempt = 0; attempt <= maxRepairs; attempt++) {
    const res = await opts.llm.chat({ ...opts.request, messages });
    usage = addUsage(usage, res.usage);
    messages = [...messages, { role: "assistant", content: res.text }];
    const v = opts.validate(res.text);
    if (v.ok) return { value: v.value, usage, calls: attempt + 1, messages };
    problems = v.problems;
    if (attempt < maxRepairs) {
      messages = [...messages, { role: "user", content: opts.repairMessage(problems) }];
    }
  }
  throw new ScreeningError("invalid_output", "Model output failed validation after repair retry", {
    details: problems,
    usage,
  });
}
