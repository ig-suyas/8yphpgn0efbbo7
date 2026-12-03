// Applies the SQL migrations in ./drizzle to DATABASE_URL.
// Uses the Supabase transaction pooler, so prepared statements are off (prepare: false).
// Prints only OK/FAIL and an error code. Never prints the connection string.
// Usage: npm run db:migrate
import { existsSync } from "node:fs";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";

if (existsSync(".env.local")) process.loadEnvFile(".env.local");

if (!process.env.DATABASE_URL?.trim()) {
  console.log("FAIL migrate: DATABASE_URL is empty");
  process.exit(1);
}

const client = postgres(process.env.DATABASE_URL, { prepare: false, max: 1, onnotice: () => {} });
try {
  await migrate(drizzle(client), { migrationsFolder: "./drizzle" });
  console.log("OK   migrate");
} catch (e) {
  console.log(`FAIL migrate code=${e?.code ?? "unknown"}`);
  process.exitCode = 1;
} finally {
  await client.end({ timeout: 5 });
}
