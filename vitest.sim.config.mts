import path from "node:path";
import { defineConfig } from "vitest/config";

// The interview simulation calls the real LLM API. Run only with `npm run sim:interview`.
export default defineConfig({
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  test: {
    environment: "node",
    include: ["src/**/*.sim.live.ts"],
    testTimeout: 4 * 60 * 60_000,
    silent: false,
    reporters: ["verbose"],
  },
});
