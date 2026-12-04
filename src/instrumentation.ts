// Runs once when a server instance starts: refuse to serve with an incomplete environment, naming
// what is missing (never any value). Skipped during `next build`, which needs no secrets.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  const { assertStartupEnv } = await import("./server/env");
  assertStartupEnv();
}
