import type { Usage } from "../types";

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  /** Ask the provider for a JSON object response. */
  json?: boolean;
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
}

export interface ChatResponse {
  /** Final answer text only. Provider reasoning output is never included. */
  text: string;
  usage: Usage;
}

/** Provider-agnostic chat client. Implement this to swap the LLM provider. */
export interface LlmClient {
  chat(request: ChatRequest): Promise<ChatResponse>;
}

export type LlmErrorKind = "http" | "timeout" | "network" | "aborted" | "bad_response" | "rate_limited";

export class LlmError extends Error {
  readonly kind: LlmErrorKind;
  readonly status?: number;
  readonly attempts: number;

  constructor(kind: LlmErrorKind, message: string, opts: { status?: number; attempts?: number } = {}) {
    super(message);
    this.name = "LlmError";
    this.kind = kind;
    this.status = opts.status;
    this.attempts = opts.attempts ?? 1;
  }
}
