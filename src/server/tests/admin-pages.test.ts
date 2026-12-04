// Admin pages answer 404 to non-admins on the server (the proxy shows them the password page first), and
// the dev preview route answers 404 in production.
// The pages are called as functions (no rendering); notFound() throws a NEXT_HTTP_ERROR_FALLBACK;404.
import { afterEach, describe, expect, it, vi } from "vitest";

const NOT_FOUND = "NEXT_HTTP_ERROR_FALLBACK;404";
const searchParams = Promise.resolve({});

async function digestOf(fn: () => unknown): Promise<string> {
  try {
    await fn();
    return "rendered";
  } catch (e) {
    return (e as { digest?: string }).digest ?? String(e);
  }
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.doUnmock("@/server/auth");
  vi.doUnmock("next/headers");
  vi.resetModules();
});

describe("dev admin preview", () => {
  // The header imports the sign-out action; the preview never calls it. Throw if anything reads a session.
  const noSession = () =>
    vi.doMock("@/server/auth", () => ({
      auth: async () => {
        throw new Error("the preview must not read the session");
      },
      signIn: async () => {},
      signOut: async () => {},
    }));

  // Runs first: React picks its JSX runtime from NODE_ENV on first load and Node caches it.
  it("renders outside production (fixture data only, no session read)", async () => {
    vi.stubEnv("NODE_ENV", "test");
    noSession();
    const { default: Page } = await import("@/app/dev/admin-preview/page");
    expect(await digestOf(() => Page({ searchParams: Promise.resolve({ view: "detail" }) }))).toBe("rendered");
  });

  it("returns 404 when NODE_ENV is production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    noSession();
    const { default: Page } = await import("@/app/dev/admin-preview/page");
    expect(await digestOf(() => Page({ searchParams }))).toBe(NOT_FOUND);
  });
});

describe("admin pages", () => {
  const users = {
    signedOut: null,
    candidate: { id: "u1", email: "someone@example.test", emailVerified: true, consented: true },
    unverifiedAdmin: { id: "u2", email: "admin@example.test", emailVerified: false, consented: true },
  };

  for (const [who, user] of Object.entries(users)) {
    it(`answer 404 when ${who}`, async () => {
      vi.stubEnv("ADMIN_EMAILS", "admin@example.test");
      vi.doMock("@/server/auth", () => ({ auth: async () => (user ? { user } : null) }));
      // A made-up admin cookie (not signed with the real secrets) changes nothing.
      vi.doMock("next/headers", () => ({ headers: async () => new Headers({ cookie: `wf_admin=${Date.now() + 60_000}.${"A".repeat(43)}` }) }));
      const layout = (await import("@/app/admin/layout")).default;
      const overview = (await import("@/app/admin/page")).default;
      const candidates = (await import("@/app/admin/candidates/page")).default;
      const detail = (await import("@/app/admin/candidates/[interviewId]/page")).default;
      expect(await digestOf(() => layout({ children: null }))).toBe(NOT_FOUND);
      expect(await digestOf(() => overview({ searchParams }))).toBe(NOT_FOUND);
      expect(await digestOf(() => candidates({ searchParams }))).toBe(NOT_FOUND);
      expect(await digestOf(() => detail({ params: Promise.resolve({ interviewId: "22222222-2222-4222-8222-000000000001" }) }))).toBe(NOT_FOUND);
    });
  }

  it("let a valid admin-password session in without a Google admin", async () => {
    vi.stubEnv("ADMIN_EMAILS", "admin@example.test");
    vi.stubEnv("AUTH_SECRET", "test-only-auth-secret-0123456789");
    vi.stubEnv("ADMIN_PASSWORD", `pw-${Math.random().toString(36).slice(2)}`);
    const { signAdminSession, secretsFromEnv } = await import("@/server/admin/password-session");
    const value = await signAdminSession(secretsFromEnv());
    vi.doMock("@/server/auth", () => ({ auth: async () => null }));
    vi.doMock("next/headers", () => ({ headers: async () => new Headers({ cookie: `wf_admin=${value}` }) }));
    const layout = (await import("@/app/admin/layout")).default;
    expect(await digestOf(() => layout({ children: null }))).toBe("rendered");
  });
});
