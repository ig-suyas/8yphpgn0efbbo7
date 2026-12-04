// Checks the database connection and that every app table exists with Row Level Security on.
// Prints only OK/FAIL lines. Never prints the connection string or error messages.
// Usage: npm run db:check
import { existsSync } from "node:fs";
import postgres from "postgres";

if (existsSync(".env.local")) process.loadEnvFile(".env.local");

const TABLES = ["users", "visits", "interviews", "turns", "question_reports", "overrides", "admin_audit", "answer_parts", "rate_limits", "daily_usage"];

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

  // Phase 4b (migration 0001) columns.
  const COLUMNS = [
    ["interviews", "stage"],
    ["interviews", "candidate_profile"],
    ["interviews", "generated_questions"],
    ["interviews", "memory_notes"],
    ["turns", "signals"],
    ["turns", "integrity"],
  ];
  const cols = await sql`
    select table_name, column_name from information_schema.columns
    where table_schema = 'public' and table_name in ('interviews', 'turns', 'users', 'visits')`;
  const have = new Set(cols.map((c) => `${c.table_name}.${c.column_name}`));
  const missing = COLUMNS.filter(([t, c]) => !have.has(`${t}.${c}`));
  if (missing.length) {
    console.log(`FAIL columns: ${missing.length} phase 4b column(s) missing (run npm run db:migrate)`);
    failed = true;
  } else {
    console.log("OK   phase 4b columns present");
  }

  // Phase 5 (migration 0002): sample-data flags and dashboard indexes.
  const P5 = [
    ["interviews", "is_demo"],
    ["users", "is_demo"],
    ["visits", "is_demo"],
  ];
  const missing5 = P5.filter(([t, c]) => !have.has(`${t}.${c}`));
  const idx = await sql`
    select indexname from pg_indexes where schemaname = 'public' and indexname = any(${[
      "interviews_status_started_idx",
      "interviews_started_at_idx",
      "interviews_user_status_idx",
      "interviews_last_activity_idx",
      "users_last_login_idx",
    ]})`;
  if (missing5.length || idx.length !== 5) {
    console.log(`FAIL phase 5: ${missing5.length} column(s), ${5 - idx.length} index(es) missing (run npm run db:migrate)`);
    failed = true;
  } else {
    console.log("OK   phase 5 columns and indexes present");
  }

  // Phase 8b (migration 0003): brain state, per-turn admin metadata, the closing stage.
  const P8 = [
    ["interviews", "brain_state"],
    ["turns", "meta"],
  ];
  const missing8 = P8.filter(([t, c]) => !have.has(`${t}.${c}`));
  const stage = await sql`
    select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'interviews_stage_check'`;
  const closing = stage.some((r) => String(r.def).includes("closing"));
  if (missing8.length || !closing) {
    console.log(`FAIL phase 8b: ${missing8.length} column(s) missing${closing ? "" : ", stage check lacks closing"} (run npm run db:migrate)`);
    failed = true;
  } else {
    console.log("OK   phase 8b columns and closing stage present");
  }

  // Phase 9 (migration 0005): audit actions for viewing, exporting and deleting a candidate.
  const audit = await sql`
    select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'admin_audit_action_check'`;
  const actions = ["view_candidate", "export_candidate", "delete_candidate_data"];
  if (!audit.some((r) => actions.every((a) => String(r.def).includes(a)))) {
    console.log("FAIL phase 9: audit actions missing (run npm run db:migrate)");
    failed = true;
  } else {
    console.log("OK   phase 9 audit actions present");
  }

  // Phase 3B (migration 0006): audit actions for the admin password sign-in and sign-out.
  const pwActions = ["admin_login", "admin_login_failed", "admin_sign_out"];
  if (!audit.some((r) => pwActions.every((a) => String(r.def).includes(`'${a}'`)))) {
    console.log("FAIL phase 3b: admin password audit actions missing (run npm run db:migrate)");
    failed = true;
  } else {
    console.log("OK   phase 3b admin password audit actions present");
  }
} catch (e) {
  console.log(`FAIL connection code=${e?.code ?? "unknown"}`);
  failed = true;
} finally {
  await sql.end({ timeout: 5 });
}
process.exitCode = failed ? 1 : 0;
