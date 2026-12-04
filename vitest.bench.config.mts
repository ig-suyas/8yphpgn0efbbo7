import path from "node:path";
import { defineConfig } from "vitest/config";

// Benchmarks call the real LLM API. Run only with `npm run bench:brain`.
export default defineConfig({
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  test: {
    environment: "node",
    include: ["src/**/*.bench.live.ts"],
    testTimeout: 20 * 60_000,
    silent: false,
    reporters: ["verbose"],
  },
});
