# Workforce screening demo

Private demo of the Workforce AI screening module. Fake data only.

## Setup

```bash
npm install
cp .env.example .env.local   # then fill in the values below
npm run db:migrate           # create the tables (see Database)
npm run db:check             # prints OK/FAIL only
npm run dev
```

### Environment variables (`.env.local`, never committed)

| Variable | What it is |
| --- | --- |
| `GROQ_API_KEY`, `GROQ_BASE_URL`, `GROQ_MODEL_CHAT`, `GROQ_MODEL_SCORE` | LLM provider (see `src/ai-screening/README.md`) |
| `DATABASE_URL` | Supabase **transaction pooler** connection string (port 6543). If the password has symbols such as `@ # / ?`, URL-encode them. |
| `AUTH_SECRET` | Random secret for Auth.js (generate with `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`) |
| `AUTH_GOOGLE_ID`, `AUTH_GOOGLE_SECRET` | Google OAuth client (Web application). Redirect URI: `http://localhost:3000/api/auth/callback/google` |
| `ADMIN_EMAILS` | Comma-separated, lowercase admin emails |
| `ACCESS_CODE` | Not used yet (phase 9) |

## Database

Supabase free Postgres, reached **only from the server** through the transaction pooler with Drizzle ORM and the `postgres` driver (`prepare: false`, which the transaction pooler requires). The Supabase client library, anon key, public API and Supabase Auth are not used. Every table has Row Level Security enabled with **no policies**, so Supabase's public API roles cannot read or write anything; the app connects as the table owner.

Tables: `users`, `visits`, `interviews`, `turns`, `question_reports`, `overrides`. Schema: `src/server/db/schema.ts`.

### Migrations

```bash
npm run db:generate   # after editing src/server/db/schema.ts: writes a new SQL file to ./drizzle
npm run db:migrate    # applies pending migrations in ./drizzle to DATABASE_URL
npm run db:check      # connection + every table exists with RLS on and 0 policies (OK/FAIL only)
```

Review each generated SQL file before applying it, and commit it with the schema change. `db:migrate` uses the same pooler string with `prepare: false`.

Free Supabase projects pause after about a week without database activity. Resume from the Supabase dashboard ("Resume project").

## Sign-in and access

- Auth.js v5 with Google only (scopes `openid email profile`), JWT sessions. The user row is upserted on sign-in.
- Only Google accounts with a verified email can sign in. While the Google consent screen is in **Testing** mode, only the listed test users can sign in.
- The sign-in page shows the demo notice. Continuing records `consent_at`.
- Deny by default (`src/proxy.ts`): every route needs a signed-in, consented user, except `/sign-in`, `/api/auth/*`, `/api/visit` and static files. Route handlers check the session again on the server.
- Admin = verified session email listed in `ADMIN_EMAILS` (case-insensitive), checked on the server (`requireAdmin`). Admin pages come in phase 5.

## Candidate API (server only, JSON, problem-details errors)

| Route | Does |
| --- | --- |
| `POST /api/visit` | Logs an anonymous visit (httpOnly `anon_id` cookie, path only, referrer origin+path, no IP) |
| `POST /api/interviews` | Start: `{ trackId, level, resumeText? }`. DSA is not selectable. One active interview per user. |
| `GET /api/interviews/current` | The in-progress or paused interview at the same question (refresh / closed tab resumes) |
| `POST /api/interviews/:id/answer` | `{ idempotencyKey, text }`. A repeated key returns the same result. Saves the answer first. |
| `POST /api/interviews/:id/pause`, `/resume` | Pause / resume |

Candidate responses contain only `interviewId`, `status`, `message` (the current interviewer message), `progress: { current, total }` and `done`. Never scores, flags, rubric, key points, gap-check output or transcript history (enforced by strict zod schemas in `src/server/interview/public.ts`). Errors are `application/problem+json` without stack traces. Rate limits are per user and in memory (per server instance).

Flow per answer: save the answer, then classify it (`repeat the question` / `give me a moment` → clarification, under 3 words → one gentle re-ask), run the hidden gap check (`planProbe`), then either one follow-up in the interviewer's own words or a neutral acknowledgement and the next question. A finished question is scored in the same request; if scoring fails the answer is kept, the report is marked `pending_retry` and retried after later requests (failed after 5 attempts).

## Scripts

- `npm run dev` – local dev server
- `npm run build` – production build
- `npm run lint` – ESLint
- `npm test` – unit tests (vitest, no network, no database)
- `npm run test:live` – one live scorer call to the LLM with fake data (reads `.env.local`, prints no secrets)
- `npm run db:generate` / `db:migrate` / `db:check` – see Database
- `node scripts/check-llm.mjs` – checks the configured LLM models are reachable (prints no secrets)

## Manual test list (needs a real Google sign-in)

Use fake answers only. Run `npm run dev`, open http://localhost:3000.

1. Signed out, open `/start`, `/interview` and `/`: each redirects to `/sign-in`. `curl -i http://localhost:3000/api/interviews/current` returns 401 `application/problem+json`.
2. `/sign-in` shows the demo notice. Continue with Google (a test user). You land on `/start`. In Supabase, `users` has your row with `consent_at` set.
3. `/start`: DSA is not in the list. Pick Back-end, Junior, start. `/interview` shows "Question 1 of 3", the intro and the question, and only an input box (no history, no timer).
4. Answer with a full answer: "Got it." appears, then the next question (or one follow-up). The send button cannot be clicked twice.
5. Send an empty answer: a gentle re-ask. Send it empty again: the next question.
6. Type "can you repeat the question?": the same question again, progress unchanged. Type "give me a moment": a calm note plus the question.
7. Refresh the page and close/reopen the tab: the same question is shown.
8. Pause, refresh: paused state. Resume: same question.
9. Finish all questions: `/done` says "Thank you, the team will be in touch." with no score.
10. In Supabase, `turns` has every turn with its kind (`main`, `followup`, `clarification`, `reask`); `question_reports` has one `ok` row per question.
11. Second account: sign in as another test user and `POST /api/interviews/<first user's id>/pause` from the browser console: 404.
12. Network tab: no response contains scores, flags, rubric, key points or a transcript.
13. `visits` gets a row per page view with path only; the `anon_id` cookie is httpOnly.

## AI screening module

`src/ai-screening/` is a self-contained, server-side-only module (interviewer, gap check, scorer, deterministic scoring, question bank). See [its README](src/ai-screening/README.md).

## Design tokens

Defined in `src/app/globals.css` (colors, type scale, spacing, radius, shadows, easing) and mirrored for motion in `src/lib/motion.ts`.
