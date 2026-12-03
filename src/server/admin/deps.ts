// Production wiring for the admin service. Server-side only.
import { DrizzleInterviewRepo } from "@/server/db/repo";
import { timingFromEnv } from "@/server/interview/flow";
import { getLlm } from "@/server/llm";
import { DrizzleAdminRepo } from "./drizzle-repo";
import type { AdminDeps } from "./service";

export function productionAdminDeps(): AdminDeps {
  return {
    admin: new DrizzleAdminRepo(),
    interview: { repo: new DrizzleInterviewRepo(), llm: getLlm, timing: timingFromEnv() },
  };
}
