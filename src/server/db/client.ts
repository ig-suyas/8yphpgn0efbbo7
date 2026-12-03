// Postgres client for Supabase's transaction pooler. Server-side only.
// prepare: false is required: the transaction pooler does not support prepared statements.
import postgres from "postgres";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { serverEnv } from "@/server/env";
import * as schema from "./schema";

export type Db = PostgresJsDatabase<typeof schema>;

const globalForDb = globalThis as unknown as { __wfDb?: Db };

export function getDb(): Db {
  if (globalForDb.__wfDb) return globalForDb.__wfDb;
  const client = postgres(serverEnv().DATABASE_URL, {
    prepare: false,
    max: 5,
    idle_timeout: 20,
    connect_timeout: 15,
    onnotice: () => {},
  });
  // Cached on globalThis so dev hot reloads reuse one pool.
  return (globalForDb.__wfDb = drizzle(client, { schema }));
}
