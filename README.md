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
| `GROQ_MODEL_STT` | Speech-to-text model for spoken answers (`whisper-large-v3-turbo`) |
| `DATABASE_URL` | Supabase **transaction pooler** connection string (port 6543). If the password has symbols such as `@ # / ?`, URL-encode them. |
| `AUTH_SECRET` | Random secret for Auth.js (generate with `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`) |
| `AUTH_GOOGLE_ID`, `AUTH_GOOGLE_SECRET` | Google OAuth client (Web application). Redirect URI: `http://localhost:3000/api/auth/callback/google` |
| `ADMIN_EMAILS` | Comma-separated, lowercase admin emails |
| `ACCESS_CODE` | Not used yet (phase 9) |
| `NEXT_PUBLIC_INTERVIEWER_AVATAR` | `on` shows the 3D interviewer avatar in the interview room; `off` or unset keeps the orb (the default). Read at build time. |

## Database

Supabase free Postgres, reached **only from the server** through the transaction pooler with Drizzle ORM and the `postgres` driver (`prepare: false`, which the transaction pooler requires). The Supabase client library, anon key, public API and Supabase Auth are not used. Every table has Row Level Security enabled with **no policies**, so Supabase's public API roles cannot read or write anything; the app connects as the table owner.

Tables: `users`, `visits`, `interviews`, `turns`, `question_reports`, `overrides`. Schema: `src/server/db/schema.ts`.

### Migrations

```bash
npm run db:generate   # after editing src/server/db/schema.ts: writes a new SQL file to ./drizzle
npm run db:migrate    # applies pending migrations in ./drizzle to DATABASE_URL
npm run db:check      # connection + every table exists with RLS on and 0 policies + phase 4b/5 columns and indexes (OK/FAIL only)
```

Review each generated SQL file before applying it, and commit it with the schema change. `db:migrate` uses the same pooler string with `prepare: false`.

Free Supabase projects pause after about a week without database activity. Resume from the Supabase dashboard ("Resume project").

## Sign-in and access

- Auth.js v5 with Google only (scopes `openid email profile`), JWT sessions. The user row is upserted on sign-in.
- Only Google accounts with a verified email can sign in. While the Google consent screen is in **Testing** mode, only the listed test users can sign in.
- The sign-in page shows the demo notice. Continuing records `consent_at`.
- Deny by default (`src/proxy.ts`): every route needs a signed-in, consented user, except `/sign-in`, `/api/auth/*`, `/api/visit` and static files. Route handlers check the session again on the server.
- Admin = verified session email listed in `ADMIN_EMAILS` (case-insensitive), checked on the server on every admin page, API route and action. Anyone else (signed out included) gets a plain 404 on `/admin*` and `/api/admin/*`.

## Admin dashboard

| Page | Shows |
| --- | --- |
| `/admin` | Funnel (unique visitors, signed in, started, completed, abandoned, in progress) with conversion, daily trend, recent interviews. Range: 7 days, 30 days, all time. |
| `/admin/candidates` | Search, filters, sort, pagination, CSV download of the filtered rows. Table on desktop, cards on tablet and phone. |
| `/admin/candidates/:interviewId` | Score basis per question (rubric, criterion scores, rationale, evidence highlighted in the transcript), overrides (original kept), AI flags, integrity signals (never change scores), transcript by turn kind, profile, resume claims, memory notes, retry scoring, delete candidate data (typed email), print. |

| API (admin only, same-origin, rate limited, problem-details errors) | Does |
| --- | --- |
| `GET /api/admin/overview?range=7d\|30d\|all&sample=0\|1` | Funnel, trend, recent |
| `GET /api/admin/candidates?q&status&track&level&sort&dir&page&pageSize&sample` | Page of candidates (page size max 100, stable order) |
| `GET /api/admin/candidates/export?...` | CSV of the filtered rows (max 5000; formula injection neutralized); writes an audit row |
| `GET /api/admin/interviews/:id` | Candidate detail |
| `DELETE /api/admin/interviews/:id` | `{ confirmEmail }`; hard delete; audit row |
| `POST /api/admin/interviews/:id/overrides` | `{ questionId, criterion, newScore 0-4, reason }`; audit row |
| `POST /api/admin/interviews/:id/retry` | `{ questionId }` for a pending or failed report; audit row |

Every override, retry, delete and CSV export writes an `admin_audit` row (who, action, target, when).

Sample data (your own database only, never in a startup path): `npm run seed:demo` adds 12 invented candidates (`@example.test`, `is_demo = true`) with visits over 30 days; `npm run seed:demo:clear` removes only `is_demo` rows. The script reads `DATABASE_URL` from `.env.local` and refuses to run when `NODE_ENV=production`, `VERCEL` or `CI` is set. Sample rows carry a "Sample" chip and can be hidden in the UI.

Design preview without sign-in: `/dev/admin-preview?view=overview|empty|candidates|detail|states` renders the admin views from fixtures in development only (404 in production).

## Candidate API (server only, JSON, problem-details errors)

| Route | Does |
| --- | --- |
| `POST /api/visit` | Logs an anonymous visit (httpOnly `anon_id` cookie, path only, referrer origin+path, no IP) |
| `POST /api/interviews` | Start: `{ trackId, level, resumeText? }`. Resume text is required for the resume round and optional extra context for every other track. DSA is not selectable. One active interview per user. |
| `GET /api/interviews/current` | The in-progress interview at the same question (a refresh or reconnect resumes). Also the keep-alive while typing. An interview idle past `INACTIVITY_LIMIT_MINUTES` is ended here and returns the calm end screen once. |
| `POST /api/interviews/:id/answer` | `{ idempotencyKey, text, signals? }`. A repeated key returns the same result. Saves the answer first. `signals` is the advisory integrity data (admin-only). |
| `POST /api/interviews/:id/answer-audio` | A spoken answer, multipart: `audio` (webm/ogg/mp4/wav, max 4 MB), `idempotencyKey`, `inputMode=voice`, `signals?` (JSON string), `durationMs?`, `peakLevel?`. Transcribed on the server, then the exact pipeline of the text route, with the **same response**. The transcript is never returned; the audio is never stored. A speech-to-text outage answers 503 `stt_unavailable` (retryable). |

There is no pause. The interview is continuous (30 to 45 minutes): a refresh resumes the same question; idle beyond `INACTIVITY_LIMIT_MINUTES` (default 15) marks it `abandoned` and the candidate sees "This session has ended. Thank you."

Candidate responses contain only `interviewId`, `status`, `message` (the current interviewer message), `progress: { current, total }` (`current` is 0 during the intro) and `done`. Never scores, flags, rubric, key points, gap-check output, profile, memory notes, integrity signals or transcript history (enforced by strict zod schemas in `src/server/interview/public.ts`). Errors are `application/problem+json` without stack traces. Rate limits are per user and in memory (per server instance).

Stages:
1. **Intro** (not scored): the AI interviewer asks about the candidate's main stack and recent work, with at most one fixed follow-up if the answer is short. Then two hidden calls: `extractProfile` (stored in `interviews.candidate_profile`) and `planQuestions` (4 tailored questions stored in `interviews.generated_questions`, retried once, else bank questions).
2. **Core**: 8 scored questions, 4 bank (preferring the candidate's stack) and 4 tailored, interleaved. Per answer: save it, classify it (`repeat the question` / `give me a moment` → clarification, under 3 words → one gentle re-ask), run the hidden gap check (`planProbe`, which also tells an answer from a question back or "I don't know"), then a follow-up that builds on what the candidate said, a brief clarification, one simpler angle, or a neutral acknowledgement and the next question. A finished question is scored and gets a hidden memory note in the same request (in parallel); if scoring fails the answer is kept, the report is marked `pending_retry` and retried after later requests (failed after 5 attempts).
3. **Closing**: a thank-you and the done screen.

Pacing is internal: after 40 minutes the current question finishes and the interview closes; at 45 minutes it closes after the next answer. A question running past `QUESTION_SOFT_LIMIT_MINUTES` (default 5) wraps up after the next answer. No timer is shown. At most 3 LLM calls per candidate turn on the normal path.

Integrity signals (admin-only, advisory): per answer the page records time to answer, focus changes (visibilitychange, window blur), paste events (never blocked) and typed characters. The server validates them, stores them in `turns.signals`, and derives `focus_lost`, `paste`, `instant_long_answer` and `long_gap` (`src/lib/integrity.ts`) into `turns.integrity`, separate from score flags. They never change scores. For spoken answers `paste` and `instant_long_answer` are skipped (they only make sense for typing); `focus_lost` and `long_gap` still apply. No camera. The microphone is used only in voice mode, only for answers, and the audio is never stored.

## Scripts

- `npm run dev` – local dev server
- `npm run build` – production build
- `npm run lint` – ESLint
- `npm test` – unit tests (vitest, no network, no database)
- `npm run test:db` – admin repository tests against `DATABASE_URL` (each test in a rolled-back transaction)
- `npm run seed:demo` / `seed:demo:clear` – sample admin data (see Admin dashboard)
- `npm run db:explain` – EXPLAIN for the dashboard queries
- `npm run qa:admin` – Playwright screenshots of the admin preview at 1440/1024/768/390 px into `.qa/admin/` plus DOM checks (needs `npm run dev`; set `PW_EXECUTABLE` if Playwright's own Chromium is not installed)
- `npm run qa:candidate` – the same for the candidate pages via `/dev/candidate-preview` into `.qa/candidate/`, plus room checks (no history or score words, the answer button locks, Ctrl+Enter sends), the account menu and a reduced-motion pass
- `npm run qa:avatar` – the 3D interviewer avatar via `/dev/candidate-preview?view=avatar&pose=...&freeze=1`: every pose (states, mouth levels, gestures, expressions, blink, reduced motion, config variants) at 1440/768/390 px into `.qa/avatar/` with one contact sheet per width, plus the room with `?avatar=on` and the DOM checks. Uses SwiftShader software GL, so it runs headless
- `npm run qa:voice` – voice mode via `/dev/candidate-preview`: every voice state (sound check, mic problems, speaking, listening, thinking, failed send) at 1440/768/390 px into `.qa/voice/` with the DOM checks and a "nothing said is shown" check, then the live flow with Chromium's fake microphone (`--use-fake-device-for-media-stream`, `--use-fake-ui-for-media-stream`, `--use-file-for-fake-audio-capture=.qa/voice/fake-mic.wav`). `MODEL=1` also waits for the in-browser Kokoro model
- `npm run voice:build` – pre-generates the interviewer's voice clips into `public/voice/` (see Voice)
- `npm run size:js` – first-load JS (gzip) of `/`, `/sign-in`, `/start` and `/interview` after `npm run build`
- `npm run test:live` – one live scorer call to the LLM with fake data (reads `.env.local`, prints no secrets)
- `npm run db:generate` / `db:migrate` / `db:check` – see Database
- `node scripts/check-llm.mjs` – checks the configured LLM and speech-to-text models are reachable (prints OK/FAIL only, no secrets)

## Manual test list (needs a real Google sign-in)

Use fake answers only. Run `npm run dev`, open http://localhost:3000.

1. Signed out, `/` shows the landing page with "Sign in to begin"; `/start` and `/interview` redirect to `/sign-in`. `curl -i http://localhost:3000/api/interviews/current` returns 401 `application/problem+json`.
2. `/sign-in` shows the demo notice. Continue with Google (a test user). You land on `/start`. In Supabase, `users` has your row with `consent_at` set.
3. `/start`: DSA is not in the list, the demo notice mentions focus and paste recording, and the resume box is optional. Pick Back-end, Junior, start. `/interview` shows "Introduction" and the AI interviewer asking about your stack and recent work, and only an input box (no history, no timer, no pause button).
4. Answer the intro in one short sentence: one follow-up. Answer it: "Question 1 of 8". In Supabase, `interviews.candidate_profile` and `generated_questions` are filled.
5. Answer with a full answer: "Got it." appears, then the next question (or one follow-up that refers to what you said). The send button cannot be clicked twice.
6. Send an empty answer: a gentle re-ask. Send it empty again: the next question. Ask a question back ("should I assume one server?"): a brief clarification. Say "I don't know": one simpler angle, then the next question.
7. Type "can you repeat the question?": the same question again, progress unchanged. Type "give me a moment": a calm note plus the question.
8. Type half an answer, refresh the page and close/reopen the tab: the same question is shown with your draft.
9. Leave the tab idle for longer than `INACTIVITY_LIMIT_MINUTES` (set it to 1 in `.env.local` to test), then refresh: "This session has ended. Thank you." `/start` allows a new interview.
10. Switch tabs and paste some text into an answer: the interview carries on normally. In Supabase, that answer's `turns.signals` and `turns.integrity` are filled.
11. Finish all questions: `/done` says "Thank you, the team will be in touch." with no score.
12. In Supabase, `turns` has every turn with its kind (`main`, `followup`, `clarification`, `reask`); `question_reports` has one `ok` row per core question (none for `intro`); `interviews.memory_notes` has one note per question.
13. Second account: sign in as another test user and `POST /api/interviews/<first user's id>/answer` from the browser console: 404.
14. Network tab: no response contains scores, flags, rubric, key points, profile, signals or a transcript.
15. `visits` gets a row per page view with path only; the `anon_id` cookie is httpOnly.
16. Admin: as a non-admin (and signed out), `/admin` shows the plain 404 page and `curl -i http://localhost:3000/api/admin/overview` returns 404. Add your email to `ADMIN_EMAILS`, sign in again: `/admin` shows the overview; the account menu opens with the keyboard and closes on Escape.
17. On a scored question, add an override with a reason: the original and the overridden values both show, the overall changes, and `admin_audit` has an `override` row. Download the CSV and delete a sample candidate (type the email): both write audit rows.

### Candidate run-through (phase 6 front end)

Use a fake identity and fake answers. Try it once on a laptop and once on a phone.

1. Landing, signed out: `/` reveals the hero once, "How it works", "What a reviewer sees", fairness and tracks reveal as you scroll; the call to action says "Sign in to begin". View source: `<meta name="robots" content="noindex, nofollow, ...">`. `curl -I http://localhost:3000/` shows `X-Robots-Tag: noindex, nofollow, noarchive`; `/robots.txt` disallows `/`.
2. Sign-in: one "Continue with Google" button and the demo notice. After Google, you land on `/start`; `/` now says "Start interview" and the header shows your account menu (admins also see "Admin").
3. Start: six tracks (no DSA), a level control, the resume box (required only for Resume-based), "What to expect" with the fairness line. Start a Front-end, Junior interview.
4. Interview, desktop: the interviewer presence on the left, the current message on the right with "Introduction" then "Question n of 8" (dots plus text, no timer). Ctrl/Cmd+Enter sends; the button locks after one click; the box clears and "Got it." shows while the interviewer thinks. No history, no scores, no red anywhere.
5. Interview, phone: compact orb at the top, the message in the middle, the answer box pinned above the keyboard; the page does not zoom when you tap the box.
6. Refresh-resume: type half an answer, refresh: the same question and your draft come back. Go back to `/`: it now says "Resume interview".
7. Network trouble: in DevTools set the network offline, send: "One moment…", then a calm note that your answer is still here. Go back online and send again: one answer is recorded (check `turns` in Supabase).
8. Finish the interview: `/done` thanks you with no score or result.
9. With `prefers-reduced-motion` on (OS setting or DevTools rendering panel), the pages are still and complete.
10. Visual QA without sign-in: `npm run dev`, then `npm run qa:candidate` (fixtures via `/dev/candidate-preview?view=landing|signin|start|room|thinking|retry|ended|done|...`, which is a 404 in production).

## AI screening module

`src/ai-screening/` is a self-contained, server-side-only module (interviewer, gap check, scorer, deterministic scoring, question bank). See [its README](src/ai-screening/README.md).

## Design tokens

Defined in `src/app/globals.css` (colors, type scale, spacing, radius, shadows, easing) and mirrored for motion in `src/lib/motion.ts`.

## Interviewer avatar (optional, phase 7)

The interview room's stage can show a stylized 3D interviewer built in code with three.js (`src/components/avatar/`), behind `NEXT_PUBLIC_INTERVIEWER_AVATAR=on`. three.js is loaded lazily and only on the interview page (and the dev preview); without WebGL, or if the avatar fails, the stage falls back to the orb. Change her look in `src/components/avatar/config.ts` (`DEFAULT_AVATAR`).

A model file placed at `public/avatar/avatar.glb` (or `avatar.vrm`) is used instead when the app is built, if it has a mouth morph target. **Record the license and source of any file placed there** before committing it; no such file is in the repo.

## Voice (phase 8)

The interviewer speaks every message and the candidate can answer out loud. Typing works exactly as before and is one click away at all times ("Type instead"). The candidate never sees any text of what they said: no captions and no transcript. The interviewer's current message stays on screen as text.

- **Settings**: one file, `src/lib/voice/config.ts` (end of answer after 3 s of silence, 180 s maximum answer, 4 MB upload cap, Kokoro voice `af_heart` at speed 1.0, mic thresholds, speech-to-text guards).
- **Interviewer voice**, per sentence: a pre-generated clip from `public/voice/` (`manifest.json` is keyed by the sha256 of the normalized sentence), else [Kokoro-82M](https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX) (Apache-2.0) running in the browser in a Web Worker through `kokoro-js` (WebGPU, else WASM q8; cached by the browser after the first download), else the browser's own speech synthesis ("basic voice"). One voice per message. Audio plays through Web Audio, and its loudness drives the interviewer's stage.
- **Rebuild the clips** after changing interviewer messages, phrases or bank questions: `npm run voice:build` (idempotent: unchanged sentences are kept; `--dry` lists the sentences). The model weights download from Hugging Face into `.cache/kokoro/` (gitignored, never committed). Needs `ffmpeg` on the PATH for mp3.
- **Spoken answers**: MediaRecorder (Opus) → `POST /api/interviews/:id/answer-audio` → Groq Whisper (`GROQ_MODEL_STT`, English, temperature 0, a short prompt with the candidate's stack terms) → guards against invented text on silence → the text pipeline. The admin transcript labels these answers "voice (machine transcript)", and the scorer is told to forgive recognition errors.

### Manual voice test list

Use fake answers only. Test on Chrome or Edge desktop, Android Chrome and iOS Safari (iOS needs HTTPS or `localhost`: use a tunnel to your own dev server only).

1. **Allow**: start an interview. "Check your sound" explains the microphone and that the audio is not saved. Allow the microphone: the level bars move when you talk. "Play a test line": you hear the interviewer. "Start the interview": the interviewer speaks the intro, then "Listening" appears.
2. **Answer**: answer out loud with a few pauses under 3 seconds; the turn does not end. Stop talking for 3 seconds: "Got it.", the thinking dots, then the next question is spoken. No text of what you said appears anywhere. In the admin detail page the turn shows "voice (machine transcript)".
3. **I'm done**: answer briefly and choose "I'm done": the answer is sent at once.
4. **Barge-in**: while the interviewer is speaking, start talking: the voice stops and "Listening" starts.
5. **Deny**: in a fresh profile, block the microphone: a calm note explains how to allow it in the site settings, and "Type my answers instead" continues the interview by typing.
6. **Mute**: mute the mic (headset switch or OS) while listening: "Your microphone seems to be muted." Unmute: it goes away.
7. **Unplug**: unplug a USB/Bluetooth mic while listening: "Your microphone disconnected." Plug it in and "Try again", or type.
8. **Long silence**: say nothing after a question: after about 45 s the interviewer asks "Are you still there?" once. With the mic at zero input for ~6 s: "We can't hear you yet."
9. **Type instead**: in any state, "Type instead" shows the answer box (same as phase 6); "Answer out loud" switches back. Refresh: the chosen mode is remembered for this interview.
10. **Speech-to-text outage**: set `GROQ_MODEL_STT` to a wrong model and answer out loud: "One moment…", then "Not sent yet" with "Send again" and the option to type. Nothing is lost.
11. **Reduced motion**: with `prefers-reduced-motion`, the stage stays still while the interviewer speaks; the mic level bars still update (without easing).
12. **Network tab**: `answer-audio` responses have the same shape as the text route's (no transcript); `/voice/*.mp3` are served as static files.
