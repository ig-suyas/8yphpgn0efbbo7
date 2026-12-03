import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Database integration tests (real Postgres from .env.local; every test rolls back). Not part of npm test.
export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    environment: "node",
    include: ["src/**/*.db.test.ts"],
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
