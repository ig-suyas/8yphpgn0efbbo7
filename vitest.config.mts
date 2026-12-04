import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    environment: "node",
    setupFiles: ["src/server/tests/setup.ts"],
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
    // Database tests need a real Postgres: they run with npm run test:db only.
    exclude: ["**/node_modules/**", "**/*.live.test.ts", "**/*.db.test.ts"],
  },
});
