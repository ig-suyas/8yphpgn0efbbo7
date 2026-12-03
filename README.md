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
- `node scripts/check-llm.mjs` – checks the configured LLM models are reachable (prints no secrets)

## Design tokens

Defined in `src/app/globals.css` (colors, type scale, spacing, radius, shadows, easing) and mirrored for motion in `src/lib/motion.ts`.
