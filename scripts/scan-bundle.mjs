// Looks for server secrets in everything the browser can download (.next/static and public/), after
// `npm run build`. Checks the real values from .env.local and well-known key shapes.
// Prints only PASS/FAIL, check names and file names: never a value.
// Usage: npm run security:bundle
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

if (existsSync(".env.local")) process.loadEnvFile(".env.local");

const ROOTS = [".next/static", "public"];
if (!existsSync(ROOTS[0])) {
  console.log("FAIL scan: no .next/static (run npm run build first)");
  process.exit(1);
}

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else out.push(path);
  }
  return out;
}
const files = ROOTS.filter(existsSync).flatMap((r) => walk(r));
const contents = files.map((f) => [f, readFileSync(f, "latin1")]);

const checks = [];
const value = (name) => process.env[name]?.trim();
for (const name of ["GROQ_API_KEY", "STT_API_KEY", "AUTH_SECRET", "AUTH_GOOGLE_SECRET", "DATABASE_URL", "ADMIN_PASSWORD"]) {
  if (value(name)) checks.push([`value of ${name}`, (text) => text.includes(value(name))]);
  else console.log(`SKIP value of ${name}: not set here`);
}
try {
  const password = decodeURIComponent(new URL(value("DATABASE_URL")).password);
  if (password.length >= 8) checks.push(["database password", (text) => text.includes(password)]);
} catch {
  console.log("SKIP database password: DATABASE_URL is not a URL here");
}
const admins = (value("ADMIN_EMAILS") ?? "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);
if (admins.length) checks.push(["an ADMIN_EMAILS address", (text) => admins.some((a) => text.toLowerCase().includes(a))]);

const SHAPES = [
  ["Groq key shape", /gsk_[A-Za-z0-9]{20,}/],
  ["Google client secret shape", /GOCSPX-[A-Za-z0-9_-]{10,}/],
  ["Postgres connection string", /postgres(?:ql)?:\/\/[^\s"'`]+:[^\s"'`@]+@/],
  ["Supabase service role", /service_role|sb_secret_[A-Za-z0-9_-]{10,}/],
  ["signed token (JWT) shape", /eyJ[A-Za-z0-9_-]{15,}\.eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{20,}/],
  ["private key block", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["server variable name", /\b(GROQ_API_KEY|STT_API_KEY|AUTH_SECRET|AUTH_GOOGLE_SECRET|DATABASE_URL)\b/],
];
for (const [name, re] of SHAPES) checks.push([name, (text) => re.test(text)]);

let failed = 0;
for (const [name, found] of checks) {
  const hits = contents.filter(([, text]) => found(text)).map(([f]) => f);
  if (hits.length) {
    failed += 1;
    console.log(`FAIL ${name}: in ${hits.slice(0, 3).join(", ")}${hits.length > 3 ? ` and ${hits.length - 3} more` : ""}`);
  } else {
    console.log(`PASS ${name}: not found`);
  }
}
console.log(`${failed ? "FAIL" : "PASS"} bundle scan: ${checks.length} checks over ${files.length} files`);
process.exitCode = failed ? 1 : 0;
