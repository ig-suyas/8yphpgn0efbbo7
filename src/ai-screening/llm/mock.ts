import type { ChatRequest, ChatResponse, LlmClient } from "./LlmClient";

type MockReply = string | Error | ChatResponse | ((req: ChatRequest) => string | ChatResponse);

/**
 * Scripted LlmClient for tests. Replies are consumed in order; every request is recorded.
 * A string reply gets a fixed usage of 10 prompt + 5 completion tokens.
 */
export class MockLlmClient implements LlmClient {
  readonly calls: ChatRequest[] = [];
  private readonly replies: MockReply[];

  constructor(replies: MockReply[] = []) {
    this.replies = [...replies];
  }

  push(...replies: MockReply[]): this {
    this.replies.push(...replies);
    return this;
  }

  get remaining(): number {
    return this.replies.length;
  }

  async chat(req: ChatRequest): Promise<ChatResponse> {
    this.calls.push(structuredClone({ ...req, signal: undefined }));
    const next = this.replies.shift();
    if (next === undefined) throw new Error("MockLlmClient: no scripted reply left");
    if (next instanceof Error) throw next;
    const value = typeof next === "function" ? next(req) : next;
    return typeof value === "string"
      ? { text: value, usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 } }
      : value;
  }
}
