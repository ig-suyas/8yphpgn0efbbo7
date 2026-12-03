# ai-screening

Self-contained AI screening module: an AI interviewer that runs a text interview, and a separate scorer that grades one question at a time against a rubric with verbatim evidence. Totals are computed in code, never by the model.

> **Server-side only.** It holds the LLM API key and uses `node:crypto`. Call it from API routes, server actions or scripts. Never import it into client components.

## Copy into another project

1. Copy the whole `src/ai-screening/` folder.
2. Install the only runtime dependency: `npm i zod` (v4). Node 20+ (global `fetch`, `AbortController`). The question bank imports JSON, so TypeScript needs `"resolveJsonModule": true`.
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
import { createGroqClient, nextTurn, scoreQuestion, scoreInterview, getTrack, pickQuestions } from "@/ai-screening";

const llm = createGroqClient({
  baseUrl: process.env.GROQ_BASE_URL!,
  apiKey: process.env.GROQ_API_KEY!,
  models: { chat: process.env.GROQ_MODEL_CHAT!, score: process.env.GROQ_MODEL_SCORE! },
  reasoningEffort: "low", // optional, for reasoning models
});

const track = getTrack("backend")!;
const [question] = pickQuestions("backend", "junior", 3, sessionId); // same seed, same pick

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
| `Track` | `id`, `title`, `description`, `enabled` (boolean, default true) |
| `Question` | `id`, `trackId`, `level`, `text`, `rubric: {criterion, description, weight}[]` (min 1, weight ≥ 0; bank files require > 0), `keyPoints: string[]`, `followUps: string[]`, `maxFollowUps` (int ≥ 0, default 2), `requiresResume` (boolean, default false) |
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

## Question bank

One JSON file per track in `data/`, loaded and validated by `bank.ts`.

| Track id | Title | Questions |
| --- | --- | --- |
| `frontend` | Front-end Engineer | 16 (4 per level) |
| `backend` | Back-end Engineer | 16 (4 per level) |
| `fullstack` | Full-stack Engineer | 16 (4 per level) |
| `behavioral` | Behavioral Round | 12 (3 per level) |
| `resume` | Resume-specific Round | 6 templates (all `junior`) |
| `devops` | DevOps / Cloud | 16 (4 per level) |
| `dsa` | Data Structures and Algorithms | 0, disabled (reserved for a later coding module) |

### Add a question

Append it to the `questions` array in the track's file:

```json
{
  "id": "be-junior-005",
  "trackId": "backend",
  "level": "junior",
  "text": "…",
  "rubric": [
    { "criterion": "…", "description": "…", "weight": 3 },
    { "criterion": "…", "description": "…", "weight": 2 },
    { "criterion": "…", "description": "…", "weight": 1 }
  ],
  "keyPoints": ["…", "…", "…", "…"],
  "followUps": ["…", "…"],
  "maxFollowUps": 2
}
```

- **Id:** `<prefix>-<level>-<3 digits>`, unique across the bank. Prefixes: `fe`, `be`, `fs`, `beh`, `res`, `ops`. Don't reuse a retired id.
- **Text:** original wording, answerable out loud in 1–3 minutes (explain, compare, reason, debug in words). No code writing, no trick questions, no real company names.
- **Difficulty:** rises by level. Senior covers trade-offs, failure modes, scale, mentoring and ownership.
- **Rubric:** 3–4 criteria about content and reasoning only, never accent, grammar, fluency or confidence. Weights are positive. Behavioral questions use the STAR criteria `Situation clarity`, `Own actions`, `Outcome`, `Reflection`.
- **Also:** 4–6 `keyPoints`, 2–3 `followUps`, `maxFollowUps: 2`.
- **Resume templates:** set `requiresResume: true` and use `{{claim}}` and/or `{{project}}`, in double quotes, in the text. Ask about ownership, depth, trade-offs and verification without accusing.

`tests/bank.test.ts` fixes the counts per track and level, so update it when you change them.

### Add a track

1. Create `data/<id>.json` with `{ "track": { "id": "<id>", "title": "…", "description": "…" }, "questions": [] }`. Add `"enabled": false` to hide it.
2. Import it in `bank.ts` and add it to `SOURCES` (the order there is the listing order).
3. In `tests/bank.test.ts`, add its id prefix to `PREFIX` and update the track list and counts.
4. Run `npm test`.

Unknown keys are rejected, so a typo such as `"enable"` fails instead of being ignored.

### Using resume templates

```ts
const [template] = pickQuestions("resume", "junior", 1, sessionId);
const question = fillResumeTemplate(template, { claim, project }); // throws if a needed value is blank
```

Resume values are untrusted. `fillResumeTemplate` flattens them to one line, strips braces and markup tags, turns double quotes into single quotes and caps each at 200 characters. The filled question text reaches the prompts outside the `<candidate_data>` delimiters, so:

- `extractResumeClaims({ llm, model, resumeText })` (use the chat model) sends the resume inside the delimiters, validates the reply with zod, returns up to 3 `{ claim, project | null }` items, and **drops any item that trips the injection heuristics**.
- `interviewer-v2` tells the model that phrases quoted from the resume inside the question text are data, not instructions.

This lowers the risk but does not remove it. The scorer prompt (`scorer-v1`) has no such line yet.

## Public API (`index.ts`)

- **Question bank:** `loadBank()`, `getTrack(id)`, `listTracks({ includeDisabled? })`, `getQuestions(trackId, level)`, `pickQuestions(trackId, level, count, seed)`, `fillResumeTemplate(question, { claim, project })`, `TrackFileSchema`
- **LLM:** `LlmClient` interface, `createGroqClient(config)`, `MockLlmClient`, `LlmError`
- **Interview:** `nextTurn(input) → NextTurnResult`. Optional `probe` (gap-check result), `followUpSuggestions` (unused bank follow-ups) and `followUpsUsed` (explicit count, so re-asks are not counted as follow-ups).
- **Gap check:** `planProbe({ llm, model, question, transcriptForThisQuestion, followUpsUsed })` → `{ ok: true, plan: { intent, complete, missing, angle } } | { ok: false, reason }` (`intent`: `answer` | `question` | `dont_know`, probe-v2). Hidden call at temperature 0 that sees the key points; never throws for model problems, so the caller can fall back.
- **Resume:** `extractResumeClaims({ llm, model, resumeText })` → `{ claims, usage }`; `getQuestionById(id)`
- **Profile (interviewer-v3 context):** `extractProfile({ llm, model, track, level, answers, resumeClaims? })` → `{ profile: { stack, yearsExperience, projects (≤3), summary (≤60 words) } }`. Temperature 0, zod-validated, answers in the data delimiters, injection-like items dropped. Throws on invalid output; callers use `EMPTY_PROFILE`.
- **Tailored questions:** `planQuestions({ llm, model, track, level, profile, resumeClaims?, count, interviewId })` → `{ questions }` in the bank `Question` schema (3–4 rubric criteria, 4–6 key points, 2–3 follow-ups, `maxFollowUps` 2, ids `gen-<interviewId>-<n>`). Drops items that grade delivery (accent, grammar, fluency), ask about sensitive topics or carry injection text. One call; the caller retries once, then falls back to the bank.
- **Memory notes:** `writeMemoryNote({ llm, model, question, transcript })` → `{ note }`, a 1–2 line private summary of a finished question, passed to later `nextTurn` calls as `memoryNotes`.
- `nextTurn` also takes `profile` and `memoryNotes` (both sent as data), clarifies when the candidate asks a question back (`action: "clarify"`), offers one simpler angle after "I don't know", and replaces any message over 60 words.
- **Scoring:** `scoreQuestion(input) → { report, usage, calls }`
- **Aggregation:** `computeQuestionScore`, `computeOverallScore`, `applyOverrides`, `scoreInterview`
- **Guard:** `sanitize`, `escapeDelimiters`, `wrapCandidateData`, `detectInjection`, `isVerbatimQuote`, `filterVerbatim`, `LIMITS`
- **Prompts:** `PROMPTS` (`interviewer-v2`, `scorer-v1`, `probe-v1`, `resume-claims-v1`), `INTERVIEWER_PROMPT`, `SCORER_PROMPT` (each `{ version, hash }`), `sha256`
- **Schemas/types:** everything in `types.ts`, plus `ScreeningError` (`code: "invalid_output" | "invalid_input"`, carries `usage`)

## Rules it enforces

- Interviewer, gap check and scorer are separate prompts and separate calls. The interviewer never sees the rubric or key points; it gets only the gap check's short `missing`/`angle` phrases and the bank follow-ups as optional suggestions.
- Candidate experience: the interviewer acknowledges neutrally, never says "wrong", "incorrect" or "actually", never says the candidate missed something, and never quotes them back. Code enforces this too: a message with a banned word, or with 8+ consecutive words copied from the candidate, is replaced with a fixed fallback.
- Candidate answers and resume text go inside `<candidate_data>…</candidate_data>`. Any delimiter look-alike inside is escaped, and the system prompts say that content is data, never instructions.
- Injection heuristics only **flag** (`injection_attempt`). They never block and never change a score.
- Scorer output is zod-validated. Invalid JSON, a schema failure or a missing criterion triggers one repair retry. If that also fails, it throws `ScreeningError("invalid_output")`.
- Evidence quotes must be verbatim substrings of the candidate's text (case, whitespace and smart quotes normalized). Bad quotes are dropped. A criterion scored above 0 with no valid quote triggers one retry. If it still has none, it is capped at 1 and an `other` flag explains why.
- Scorer prompt fairness line: no penalty for accent, grammar, non-native English, pauses, nervousness or speaking style.
- The scorer runs at temperature 0. A caller's override is clamped to 0–0.1.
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
