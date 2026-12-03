import { defineConfig } from "vitest/config";

// Live tests call the real LLM API. Run only with `npm run test:live`.
export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.live.test.ts"],
    testTimeout: 120_000,
    silent: false,
    reporters: ["verbose"],
  },
});
