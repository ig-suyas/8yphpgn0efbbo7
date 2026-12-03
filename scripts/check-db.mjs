// Checks the database connection and that every app table exists with Row Level Security on.
// Prints only OK/FAIL lines. Never prints the connection string or error messages.
// Usage: npm run db:check
import { existsSync } from "node:fs";
import postgres from "postgres";

if (existsSync(".env.local")) process.loadEnvFile(".env.local");

const TABLES = ["users", "visits", "interviews", "turns", "question_reports", "overrides"];

if (!process.env.DATABASE_URL?.trim()) {
  console.log("FAIL connection: DATABASE_URL is empty");
  process.exit(1);
}

const sql = postgres(process.env.DATABASE_URL, { prepare: false, max: 1, connect_timeout: 15, onnotice: () => {} });
let failed = false;
try {
  await sql`select 1`;
  console.log("OK   connection");

  const rows = await sql`
    select c.relname as name, c.relrowsecurity as rls,
      (select count(*) from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname)::int as policies
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r' and c.relname = any(${TABLES})`;
  const byName = new Map(rows.map((r) => [r.name, r]));
  for (const t of TABLES) {
    const r = byName.get(t);
    if (!r) {
      console.log(`FAIL table ${t}: missing (run npm run db:migrate)`);
      failed = true;
    } else if (!r.rls || r.policies !== 0) {
      console.log(`FAIL table ${t}: rls=${r.rls} policies=${r.policies}`);
      failed = true;
    } else {
      console.log(`OK   table ${t} (rls on, 0 policies)`);
    }
  }
} catch (e) {
  console.log(`FAIL connection code=${e?.code ?? "unknown"}`);
  failed = true;
} finally {
  await sql.end({ timeout: 5 });
}
process.exitCode = failed ? 1 : 0;
