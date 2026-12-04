// Startup environment check and the committed .env.example. Fake values only.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { dropBlankAuthEnv } from "@/server/auth/config";
import { StartupEnvSchema, assertStartupEnv, checkStartupEnv } from "@/server/env";

const GOOD = {
  DATABASE_URL: "postgres://fake-user:fake-pass@localhost:6543/fake",
  GROQ_API_KEY: "fake-key-for-tests",
  GROQ_BASE_URL: "https://llm.example.test/v1",
  GROQ_MODEL_CHAT: "chat-model",
  GROQ_MODEL_SCORE: "score-model",
  AUTH_SECRET: "fake-secret-of-enough-length",
  AUTH_GOOGLE_ID: "fake-id",
  AUTH_GOOGLE_SECRET: "fake-google-secret",
};

describe("startup environment", () => {
  it("passes with the required names, and treats empty optional ones as unset", () => {
    expect(checkStartupEnv({ ...GOOD, GROQ_MODEL_BRAIN: "", INACTIVITY_LIMIT_MINUTES: "", AUTH_URL: "", NEXT_PUBLIC_INTERVIEWER_AVATAR: "" })).toEqual({
      missing: [],
      invalid: [],
    });
  });

  it("drops blank Auth.js host variables, which would otherwise switch host trust off", () => {
    const env: Record<string, string | undefined> = { AUTH_URL: "", AUTH_TRUST_HOST: "  ", AUTH_SECRET: "" };
    dropBlankAuthEnv(env);
    expect(env).toEqual({ AUTH_SECRET: "" });
    const set: Record<string, string | undefined> = { AUTH_URL: "https://app.example.test", AUTH_TRUST_HOST: "true" };
    dropBlankAuthEnv(set);
    expect(set).toEqual({ AUTH_URL: "https://app.example.test", AUTH_TRUST_HOST: "true" });
  });

  it("lists every missing name at once", () => {
    expect(() => assertStartupEnv({})).toThrow(/Missing environment variables: .*AUTH_GOOGLE_ID.*DATABASE_URL.*GROQ_API_KEY/);
    expect(checkStartupEnv({ ...GOOD, DATABASE_URL: "  " }).missing).toEqual(["DATABASE_URL"]);
  });

  it("names invalid variables without ever printing a value", () => {
    const bad = { ...GOOD, AUTH_SECRET: "CANARY-short", GROQ_BASE_URL: "CANARY not a url", INACTIVITY_LIMIT_MINUTES: "CANARY-nan" };
    let message = "";
    try {
      assertStartupEnv(bad);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toContain("Invalid environment variables: AUTH_SECRET, GROQ_BASE_URL, INACTIVITY_LIMIT_MINUTES.");
    expect(message).not.toContain("CANARY");
    expect(message).not.toContain(GOOD.GROQ_API_KEY);
  });
});

describe(".env.example", () => {
  const lines = readFileSync(".env.example", "utf8").split(/\r?\n/);

  it("holds names and comments only, never a value", () => {
    for (const line of lines) {
      if (!line.trim() || line.startsWith("#")) continue;
      expect(line).toMatch(/^[A-Z][A-Z0-9_]*=$/);
    }
  });

  it("lists every variable the startup check knows", () => {
    const names = new Set(lines.filter((l) => !l.startsWith("#")).map((l) => l.split("=")[0]));
    for (const name of Object.keys(StartupEnvSchema.shape)) expect(names, name).toContain(name);
  });
});
