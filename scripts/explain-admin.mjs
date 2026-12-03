// EXPLAIN for the admin dashboard queries. Prints plan node names only (no data, no connection string).
// Usage: npm run db:explain
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import postgres from "postgres";

const url = parseEnv(readFileSync(".env.local", "utf8")).DATABASE_URL;
if (!url) {
  console.log("FAIL explain: DATABASE_URL is empty in .env.local");
  process.exit(1);
}
const sql = postgres(url, { prepare: false, max: 1, connect_timeout: 15, onnotice: () => {} });
const Q = {
  "status filter, newest first": `select id from interviews where status = 'completed' order by started_at desc, id desc limit 25`,
  "started_at range (funnel)": `select count(*) from interviews where started_at >= now() - interval '7 days'`,
  "user_id lookup (delete)": `select 1 from interviews where user_id = '00000000-0000-4000-8000-000000000000'`,
  "last activity sort": `select id from interviews order by last_activity_at desc, id desc limit 25`,
  "signed in (funnel)": `select count(*) from users where last_login_at >= now() - interval '7 days'`,
};
try {
  const [{ n }] = await sql`select count(*)::int as n from interviews`;
  console.log(`interviews rows: ${n}`);
  for (const off of [false, true]) {
    console.log(off ? "-- enable_seqscan = off (shows the index the planner would use at scale) --" : "-- default planner --");
    await sql.begin(async (tx) => {
      if (off) await tx.unsafe("set local enable_seqscan = off");
      for (const [name, q] of Object.entries(Q)) {
        const rows = await tx.unsafe(`explain ${q}`);
        const plan = rows
          .map((r) => r["QUERY PLAN"].trim().replace(/\s+\(cost.*$/, "").replace(/^->\s*/, ""))
          .filter((l) => /Scan|Sort|Limit|Aggregate/.test(l))
          .join(" > ");
        console.log(`${name}: ${plan}`);
      }
    });
  }
} catch (e) {
  console.log(`FAIL explain code=${e?.code ?? "unknown"}`);
  process.exitCode = 1;
} finally {
  await sql.end({ timeout: 5 });
}
