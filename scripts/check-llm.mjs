// Checks that the configured Groq models exist and answer a tiny chat request, and that the
// speech-to-text model (GROQ_MODEL_STT) is listed (it is not sent a chat request).
// Prints only OK/FAIL, HTTP status codes and model names. Never prints the key.
// Usage: node scripts/check-llm.mjs
import { existsSync } from "node:fs";

if (existsSync(".env.local")) process.loadEnvFile(".env.local");

const { GROQ_API_KEY, GROQ_BASE_URL, GROQ_MODEL_SCORE, GROQ_MODEL_CHAT, GROQ_MODEL_STT } =
  process.env;

if (!GROQ_API_KEY?.trim()) {
  console.log("FAIL key: GROQ_API_KEY is empty");
  process.exit(1);
}
if (!GROQ_BASE_URL || !GROQ_MODEL_SCORE || !GROQ_MODEL_CHAT || !GROQ_MODEL_STT) {
  console.log("FAIL env: GROQ_BASE_URL, GROQ_MODEL_SCORE, GROQ_MODEL_CHAT and GROQ_MODEL_STT are required");
  process.exit(1);
}

const base = GROQ_BASE_URL.replace(/\/+$/, "");
const headers = {
  Authorization: `Bearer ${GROQ_API_KEY.trim()}`,
  "Content-Type": "application/json",
};
let failed = false;

// (a) list models
let ids = [];
try {
  const res = await fetch(`${base}/models`, { headers });
  if (res.ok) {
    const body = await res.json();
    ids = (body.data ?? []).map((m) => m.id);
    console.log(`OK   list models  status=${res.status} count=${ids.length}`);
  } else {
    console.log(`FAIL list models  status=${res.status}`);
    failed = true;
  }
} catch {
  console.log("FAIL list models  network error");
  failed = true;
}

const models = [
  ["GROQ_MODEL_SCORE", GROQ_MODEL_SCORE],
  ["GROQ_MODEL_CHAT", GROQ_MODEL_CHAT],
];

for (const [name, model] of [...models, ["GROQ_MODEL_STT", GROQ_MODEL_STT]]) {
  if (!ids.length) break;
  if (ids.includes(model)) {
    console.log(`OK   exists       ${name}=${model}`);
  } else {
    console.log(`FAIL exists       ${name}=${model} not in model list`);
    const similar = ids.filter((id) =>
      name === "GROQ_MODEL_STT" ? id.includes("whisper") : id.includes("gpt-oss") || id.includes("llama"),
    );
    if (similar.length) console.log(`     candidates:  ${similar.join(", ")}`);
    failed = true;
  }
}

// (b) one tiny chat request per model
for (const [name, model] of models) {
  try {
    const res = await fetch(`${base}/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: "Reply with the single word: ok" }],
        max_completion_tokens: 64,
      }),
    });
    if (res.ok) {
      const body = await res.json();
      console.log(`OK   chat         ${name}=${model} status=${res.status} served_by=${body.model ?? "?"}`);
    } else {
      console.log(`FAIL chat         ${name}=${model} status=${res.status}`);
      failed = true;
    }
  } catch {
    console.log(`FAIL chat         ${name}=${model} network error`);
    failed = true;
  }
}

console.log(failed ? "RESULT: FAIL" : "RESULT: OK");
process.exit(failed ? 1 : 0);
