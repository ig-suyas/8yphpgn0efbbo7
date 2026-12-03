# Workforce screening demo

Private demo of the Workforce AI screening module. Fake data only.

## Setup

```bash
npm install
cp .env.example .env.local   # then fill in GROQ_API_KEY and ACCESS_CODE
npm run dev
```

## Scripts

- `npm run dev` – local dev server
- `npm run build` – production build
- `npm run lint` – ESLint
- `npm test` – unit tests (vitest, no network)
- `npm run test:live` – one live scorer call to the LLM with fake data (reads `.env.local`, prints no secrets)
- `node scripts/check-llm.mjs` – checks the configured LLM models are reachable (prints no secrets)

## AI screening module

`src/ai-screening/` is a self-contained, server-side-only module (interviewer, scorer, deterministic scoring, question bank). See [its README](src/ai-screening/README.md).

The question bank is JSON in `src/ai-screening/data/`, one file per track. To change it, see [add a question](src/ai-screening/README.md#add-a-question) and [add a track](src/ai-screening/README.md#add-a-track).

## Design tokens

Defined in `src/app/globals.css` (colors, type scale, spacing, radius, shadows, easing) and mirrored for motion in `src/lib/motion.ts`.
