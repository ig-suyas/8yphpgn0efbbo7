// First-load JS per page from a production build (`npm run build` first): every client chunk the
// prerendered HTML shell references (script tags and the RSC payload), gzip level 9, summed.
// Works for pages behind sign-in (the static shell is prerendered). Usage: node scripts/js-size.mjs
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

const PAGES = { "/": "index.html", "/sign-in": "sign-in.html", "/start": "start.html", "/interview": "interview.html" };
const root = join(process.cwd(), ".next");

for (const [route, file] of Object.entries(PAGES)) {
  const html = join(root, "server", "app", file);
  if (!existsSync(html)) {
    console.log(`${route.padEnd(11)} (no prerendered shell)`);
    continue;
  }
  const chunks = new Set(readFileSync(html, "utf8").match(/static\/chunks\/[A-Za-z0-9_.~-]+\.js/g) ?? []);
  let raw = 0;
  let gz = 0;
  for (const c of chunks) {
    const buf = readFileSync(join(root, c));
    raw += buf.length;
    gz += gzipSync(buf, { level: 9 }).length;
  }
  console.log(`${route.padEnd(11)} ${(gz / 1024).toFixed(1).padStart(6)} KB gzip  ${(raw / 1024).toFixed(1).padStart(7)} KB raw  ${chunks.size} chunks`);
}
