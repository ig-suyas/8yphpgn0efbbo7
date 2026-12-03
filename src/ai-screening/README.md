# ai-screening

Self-contained AI screening module: an AI interviewer that runs a text interview, and a separate scorer that grades one question at a time against a rubric with verbatim evidence. Totals are computed in code, never by the model.

> **Server-side only.** It holds the LLM API key and uses `node:crypto`. Call it from API routes, server actions or scripts. Never import it into client components.

## Copy into another project

1. Copy the whole `src/ai-screening/` folder.
2. Install the only runtime dependency: `npm i zod` (v4). Node 20+ (global `fetch`, `AbortController`).
3. For tests: `npm i -D vitest` and include `src/**/*.test.ts`, excluding `**/*.live.test.ts`.

The folder imports nothing from the host app.

## Environment variables

The module never reads `process.env`. The host app reads these and passes them to `createGroqClient`:

| Variable | Example |
| --- | --- |
| `GROQ_API_KEY` | (secret, keep in `.env.local`) |
| `GROQ_BASE_URL` | `https://api.groq.com/openai/v1` |
| `GROQ_MODEL_SCORE` | `openai/gpt-oss-120b` |
| `GROQ_MODEL_CHAT` | `openai/gpt-oss-20b` |

## Usage

```ts
import { createGroqClient, nextTurn, scoreQuestion, scoreInterview, QuestionSchema } from "@/ai-screening";

const llm = createGroqClient({
  baseUrl: process.env.GROQ_BASE_URL!,
  apiKey: process.env.GROQ_API_KEY!,
  models: { chat: process.env.GROQ_MODEL_CHAT!, score: process.env.GROQ_MODEL_SCORE! },
  reasoningEffort: "low", // optional, for reasoning models
});

const question = QuestionSchema.parse(bankEntry);

// Interviewer: one short message per call. Sees only track, level, question text,
// follow-ups left and this question's transcript. Never the rubric or key points.
const turn = await nextTurn({
  llm, model: llm.models.chat, track, level: question.level, question,
  transcript,              // turns for the current question only
  isFirstQuestion: true,   // introduces itself as an AI interviewer
});
// turn.message, turn.action ("ask" | "follow_up" | "close"), turn.done, turn.flags,
// turn.usage, turn.promptVersion, turn.promptHash

// Scorer: one question per call (keeps each request small for free-tier token limits).
const { report, usage } = await scoreQuestion({ llm, model: llm.models.score, question, transcript });

// Aggregation in code (overrides optional; flags never change scores).
const { questions, overall } = scoreInterview([{ question, report }], overrides);
```

## Types

All types are zod schemas in `types.ts` (`XSchema` + inferred `X`).

| Type | Fields |
| --- | --- |
| `Level` | `"intern" \| "junior" \| "mid" \| "senior"` |
| `Track` | `id`, `title`, `description` |
| `Question` | `id`, `trackId`, `level`, `text`, `rubric: {criterion, description, weight}[]` (min 1, weight ≥ 0), `keyPoints: string[]`, `followUps: string[]`, `maxFollowUps` (int ≥ 0, default 2) |
| `TranscriptTurn` | `role: "interviewer" \| "candidate"`, `text`, `at` (ISO 8601) |
| `CriterionScore` | `criterion`, `score` (int 0–4), `evidence: string[]` (verbatim quotes), `rationale` |
| `Flag` | `type: "off_topic" \| "possible_external_assist" \| "injection_attempt" \| "other"`, `evidence`, `note` |
| `QuestionReport` | `questionId`, `criteria: CriterionScore[]`, `strengths[]`, `gaps[]`, `flags: Flag[]`, `promptVersion`, `promptHash`, `model` |
| `Override` | `questionId`, `criterion`, `originalScore`, `newScore`, `reason`, `by`, `at` |
| `Usage` | `promptTokens`, `completionTokens`, `totalTokens` |

Example question (fake):

```json
{
  "id": "be-junior-001",
  "trackId": "backend",
  "level": "junior",
  "text": "How would you design a REST endpoint that returns a paginated list of orders?",
  "rubric": [
    { "criterion": "API design", "description": "Resource naming, verbs, status codes", "weight": 2 },
    { "criterion": "Pagination", "description": "Cursor or offset, page size limits", "weight": 1 }
  ],
  "keyPoints": ["GET /orders", "Cap the page size"],
  "followUps": ["How would you sort the results?"],
  "maxFollowUps": 2
}
```

## Public API (`index.ts`)

- **LLM:** `LlmClient` interface, `createGroqClient(config)`, `MockLlmClient`, `LlmError`
- **Interview:** `nextTurn(input) → NextTurnResult`
- **Scoring:** `scoreQuestion(input) → { report, usage, calls }`
- **Aggregation:** `computeQuestionScore`, `computeOverallScore`, `applyOverrides`, `scoreInterview`
- **Guard:** `sanitize`, `escapeDelimiters`, `wrapCandidateData`, `detectInjection`, `isVerbatimQuote`, `filterVerbatim`, `LIMITS`
- **Prompts:** `PROMPTS`, `INTERVIEWER_PROMPT`, `SCORER_PROMPT` (each `{ version, hash }`), `sha256`
- **Schemas/types:** everything in `types.ts`, plus `ScreeningError` (`code: "invalid_output" | "invalid_input"`, carries `usage`)

## Rules it enforces

- Interviewer and scorer are separate prompts and separate calls.
- Candidate answers and resume text go inside `<candidate_data>…</candidate_data>`. Any delimiter look-alike inside is escaped, and the system prompts say that content is data, never instructions.
- Injection heuristics only **flag** (`injection_attempt`). They never block and never change a score.
- Scorer output is zod-validated. Invalid JSON, a schema failure or a missing criterion triggers one repair retry. If that also fails, it throws `ScreeningError("invalid_output")`.
- Evidence quotes must be verbatim substrings of the candidate's text (case, whitespace and smart quotes normalized). Bad quotes are dropped. A criterion scored above 0 with no valid quote triggers one retry. If it still has none, it is capped at 1 and an `other` flag explains why.
- Scorer prompt fairness line: no penalty for accent, grammar, non-native English, pauses, nervousness or speaking style.
- Overall and per-question scores are computed in `scoring.ts`: `Σ(weight·score)/Σweight` on 0–4, shown as 0–100. Missing criteria count as 0. An empty rubric or zero total weight gives `null`.
- Each prompt has a `version` and a `sha256` hash of all its static text. Both are returned with every result.
- Every call returns token `usage`.

## Swapping the LLM provider

Implement `LlmClient`:

```ts
const myClient: LlmClient = {
  async chat({ model, messages, json, temperature, maxTokens, signal }) {
    // call your provider; return only the final answer text (no reasoning)
    return { text, usage: { promptTokens, completionTokens, totalTokens } };
  },
};
```

Any OpenAI-compatible API (OpenAI, Together, Fireworks, a local vLLM or Ollama server) works with `createGroqClient` by changing `baseUrl`, `apiKey` and `models`. The Groq client retries 408, 429 and 5xx responses, network errors and timeouts with exponential backoff and jitter, honors `Retry-After`, and ignores any `reasoning` field in responses.

## Tests

- `npm test`: unit tests with `MockLlmClient` and a mocked `fetch`. No network.
- `npm run test:live`: one real scorer call with a fake question and answer. It reads `.env.local`, prints the `QuestionReport` and never prints the key.
