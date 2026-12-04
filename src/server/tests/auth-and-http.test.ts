// Admin check, session guard, problem details, rate limiting, visit sanitizing. Fake data only.
import { describe, expect, it, vi } from "vitest";
import { isAdmin, parseAdminEmails } from "@/server/auth/admin";
import { checkUser } from "@/server/auth/guard";
import { HttpError, errorResponse, parseOr422, problem, readJson } from "@/server/http";
import { AnswerBodySchema, StartBodySchema } from "@/server/interview/public";
import { MemoryRateStore, checkRate, clientIp, enforceRateLimit, setRateStore, type RateRule } from "@/server/rate-limit";
import { cleanPath, cleanReferrer, isAnonId } from "@/server/visits";
import { classifyAnswer } from "@/server/interview/flow";

describe("admin check", () => {
  const admins = parseAdminEmails(" Admin@Example.com ,second@example.com,not-an-email, ");

  it("parses ADMIN_EMAILS lowercase and trimmed", () => {
    expect([...admins]).toEqual(["admin@example.com", "second@example.com"]);
  });

  it("is case-insensitive and needs a verified email", () => {
    expect(isAdmin({ email: "ADMIN@example.com", emailVerified: true }, admins)).toBe(true);
    expect(isAdmin({ email: "admin@example.com", emailVerified: false }, admins)).toBe(false);
    expect(isAdmin({ email: "admin@example.com" }, admins)).toBe(false);
    expect(isAdmin({ email: "someone@example.com", emailVerified: true }, admins)).toBe(false);
    expect(isAdmin(null, admins)).toBe(false);
    expect(isAdmin({ email: "admin@example.com", emailVerified: true }, parseAdminEmails(""))).toBe(false);
  });
});

describe("session guard", () => {
  const ok = { id: "u1", email: "a@example.com", emailVerified: true, consented: true };
  const code = (fn: () => unknown) => {
    try {
      fn();
      return "ok";
    } catch (e) {
      return (e as HttpError).code;
    }
  };

  it("denies by default", () => {
    expect(code(() => checkUser(null))).toBe("unauthenticated");
    expect(code(() => checkUser({}))).toBe("unauthenticated");
    expect(code(() => checkUser({ ...ok, emailVerified: false }))).toBe("email_not_verified");
    expect(code(() => checkUser({ ...ok, consented: false }))).toBe("consent_required");
    expect(code(() => checkUser(ok))).toBe("ok");
  });
});

describe("problem details", () => {
  it("uses application/problem+json and never leaks error details", async () => {
    const res = errorResponse(new Error("secret stack details"), "test");
    expect(res.status).toBe(500);
    expect(res.headers.get("content-type")).toBe("application/problem+json");
    const body = await res.json();
    expect(JSON.stringify(body)).not.toContain("secret");
    expect(body).not.toHaveProperty("stack");
    expect(body).toMatchObject({ status: 500, code: "internal_error" });
  });

  it("maps HttpError, including headers", async () => {
    const res = errorResponse(new HttpError(429, "rate_limited", "Slow down", undefined, { "Retry-After": "5" }), "t");
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("5");
    const plain = problem(404, "not_found", "x");
    const body = await plain.json();
    expect(body).toEqual({ type: "about:blank", title: "x", status: 404, code: "not_found", requestId: plain.headers.get("x-request-id") });
  });
});

describe("input validation", () => {
  const req = (body: string, headers: Record<string, string> = { "content-type": "application/json" }) =>
    new Request("http://localhost/api", { method: "POST", body, headers });

  it("rejects non-JSON, oversized and invalid bodies", async () => {
    await expect(readJson(req("{}", { "content-type": "text/plain" }), StartBodySchema, 100)).rejects.toMatchObject({ status: 415 });
    await expect(readJson(req("x".repeat(200)), StartBodySchema, 100)).rejects.toMatchObject({ status: 413 });
    await expect(readJson(req("{bad"), StartBodySchema, 100)).rejects.toMatchObject({ status: 400 });
    await expect(readJson(req('{"trackId":"backend","level":"guru"}'), StartBodySchema, 1000)).rejects.toMatchObject({ status: 422 });
    await expect(readJson(req('{"trackId":"backend","level":"junior","extra":1}'), StartBodySchema, 1000)).rejects.toMatchObject({
      status: 422,
    });
  });

  it("answer body needs a well-formed idempotency key and caps text size", () => {
    expect(() => parseOr422(AnswerBodySchema, { idempotencyKey: "short", text: "a" })).toThrow(HttpError);
    expect(() => parseOr422(AnswerBodySchema, { idempotencyKey: "abc def ghi", text: "a" })).toThrow(HttpError);
    expect(() => parseOr422(AnswerBodySchema, { idempotencyKey: "abcdefgh", text: "a".repeat(6001) })).toThrow(HttpError);
    expect(parseOr422(AnswerBodySchema, { idempotencyKey: "abcdefgh-123", text: "" })).toEqual({ idempotencyKey: "abcdefgh-123", text: "" });
  });
});

describe("rate limit", () => {
  const limit: RateRule = { name: "t", windowMs: 60_000, perUser: 2, perIp: 3 };

  it("allows up to the limit per user per window", async () => {
    setRateStore(new MemoryRateStore());
    expect((await checkRate(limit, { user: "u1" }, "t", 0)).ok).toBe(true);
    expect((await checkRate(limit, { user: "u1" }, "t", 1_000)).ok).toBe(true);
    expect(await checkRate(limit, { user: "u1" }, "t", 59_000)).toEqual({ ok: false, retryAfterSec: 1 });
    expect((await checkRate(limit, { user: "u2" }, "t", 59_000)).ok).toBe(true);
  });

  it("starts a fresh count when the window rolls over", async () => {
    setRateStore(new MemoryRateStore());
    for (let i = 0; i < 3; i++) await checkRate(limit, { user: "u1" }, "t", 59_999);
    expect((await checkRate(limit, { user: "u1" }, "t", 59_999)).ok).toBe(false);
    expect(await checkRate(limit, { user: "u1" }, "t", 60_000)).toEqual({ ok: true, retryAfterSec: 0 });
  });

  it("also limits one IP address across different users", async () => {
    setRateStore(new MemoryRateStore());
    for (const user of ["a", "b", "c"]) expect((await checkRate(limit, { user, ip: "203.0.113.7" }, "t", 0)).ok).toBe(true);
    expect((await checkRate(limit, { user: "d", ip: "203.0.113.7" }, "t", 0)).ok).toBe(false);
    expect((await checkRate(limit, { user: "d", ip: "203.0.113.8" }, "t", 0)).ok).toBe(true);
  });

  it("lets exactly one of two parallel requests through when one place is left", async () => {
    setRateStore(new MemoryRateStore());
    const one = { ...limit, perUser: 1 };
    const results = await Promise.all([checkRate(one, { user: "u" }, "t", 0), checkRate(one, { user: "u" }, "t", 0)]);
    expect(results.map((r) => r.ok).sort()).toEqual([false, true]);
  });

  it("throws a friendly 429 with Retry-After", async () => {
    setRateStore(new MemoryRateStore());
    await expect(enforceRateLimit({ ...limit, perUser: 0 }, { user: "k" }, "t", 0)).rejects.toMatchObject({
      status: 429,
      code: "rate_limited",
      title: "Too many requests. Please wait a moment and try again.",
      headers: { "Retry-After": "60" },
    });
  });

  it("keeps counting in this instance when the shared store is down, and stores no raw identifiers", async () => {
    const seen: string[] = [];
    setRateStore({
      increment: async (hits) => {
        seen.push(...hits.map((h) => h.key));
        throw new Error("connection refused");
      },
      peek: async () => {
        throw new Error("connection refused");
      },
    });
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const one = { ...limit, perUser: 1 };
    expect((await checkRate(one, { user: "someone@example.test", ip: "203.0.113.9" }, "t", 0)).ok).toBe(true);
    expect((await checkRate(one, { user: "someone@example.test", ip: "203.0.113.9" }, "t", 0)).ok).toBe(false);
    expect(seen.join(" ")).not.toMatch(/someone|203\.0\.113/);
    expect(quiet.mock.calls.flat().join(" ")).not.toMatch(/someone|203\.0\.113|refused/);
    quiet.mockRestore();
    setRateStore(new MemoryRateStore());
  });

  it("reads the client address from the platform headers", () => {
    expect(clientIp(new Headers({ "x-forwarded-for": "198.51.100.4, 10.0.0.1" }))).toBe("198.51.100.4");
    expect(clientIp(new Headers({ "x-real-ip": "198.51.100.5", "x-forwarded-for": "1.1.1.1" }))).toBe("198.51.100.5");
    expect(clientIp(new Headers())).toBe("unknown");
  });
});

describe("visit sanitizing", () => {
  it("keeps the pathname only and drops query strings", () => {
    expect(cleanPath("/start?email=a@b.c#x")).toBe("/start");
    expect(cleanPath("//evil.example/x")).toBeNull();
    expect(cleanPath("https://x.example/")).toBeNull();
  });

  it("keeps referrer origin + path only", () => {
    expect(cleanReferrer("https://www.example.com/search?q=private")).toBe("https://www.example.com/search");
    expect(cleanReferrer("javascript:alert(1)")).toBeNull();
    expect(cleanReferrer("not a url")).toBeNull();
    expect(cleanReferrer(null)).toBeNull();
  });

  it("accepts only UUID anon ids", () => {
    expect(isAnonId("11111111-1111-4111-8111-111111111111")).toBe(true);
    expect(isAnonId("x; Path=/")).toBe(false);
    expect(isAnonId(undefined)).toBe(false);
  });
});

describe("answer classification", () => {
  it.each([
    // Empty or no letters: a gentle re-ask without the model. Short real answers go to the brain.
    ["", "empty"],
    ["  ...  ", "empty"],
    ["idk", "answer"],
    ["no idea", "answer"],
    ["pardon?", "repeat"],
    ["Sorry?", "repeat"],
    ["what do you mean by idempotent", "answer"],
    ["Could you repeat the question?", "repeat"],
    ["sorry, what was the question", "repeat"],
    ["give me a moment", "moment"],
    ["one sec", "moment"],
    ["let me think", "moment"],
    ["I don't know this one", "answer"],
    ["I would repeat the request with exponential backoff and a jitter so retries do not pile up together.", "answer"],
    // Found by the simulation: a longer, polite repeat request is still a repeat.
    ["Um, could you please repeat that part about the serializers and viewsets? I want to be sure I understand your question.", "repeat"],
    ["Would you say it again? I missed the middle part about paging through the orders list, sorry.", "repeat"],
    ["Could you repeat the whole job if it fails halfway, or would you rather resume it from where it stopped?", "answer"],
  ])("%j -> %s", (text, expected) => {
    expect(classifyAnswer(text)).toBe(expected);
  });
});
