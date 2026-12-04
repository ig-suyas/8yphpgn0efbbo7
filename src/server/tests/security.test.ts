// Every API route through its real handler: who may call it, whose data it touches, where the request
// may come from, how big it may be, and what an error gives away. Auth, database and model are fakes.
// Fake data only.
import { readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { contentSecurityPolicy, securityHeaders } from "@/lib/security-headers";
import { MemoryAdminRepo } from "@/server/admin/memory-repo";
import { HttpError } from "@/server/http";
import { MemoryInterviewRepo } from "@/server/interview/memory-repo";
import { startInterview } from "@/server/interview/service";
import { MAX_VISIT_BYTES } from "@/server/visits";
import { FakeLlm } from "./helpers";

type User = { id: string; email: string; emailVerified: boolean; consented: boolean };
const state = vi.hoisted(() => ({
  user: null as User | null,
  repo: null as unknown,
  admin: null as unknown,
  llm: null as unknown,
  visits: [] as unknown[],
}));

vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), after: () => {} }));
vi.mock("next/navigation", () => ({ unstable_rethrow: () => {}, notFound: () => {} }));
vi.mock("@/server/auth", () => ({
  auth: async () => (state.user ? { user: state.user } : null),
  handlers: { GET: async () => new Response("auth"), POST: async () => new Response("auth") },
}));
vi.mock("@/server/auth/session", () => ({
  requireUser: async () => {
    if (!state.user) throw new HttpError(401, "unauthenticated", "Please sign in.");
    return state.user;
  },
}));
vi.mock("@/server/db/repo", () => ({
  DrizzleInterviewRepo: class {
    constructor() {
      return state.repo as never;
    }
  },
  insertVisit: async (v: unknown) => void state.visits.push(v),
}));
vi.mock("@/server/admin/deps", () => ({
  productionAdminDeps: () => ({
    admin: state.admin,
    interview: { repo: state.repo, llm: () => ({ client: state.llm, chatModel: "c", scoreModel: "s" }) },
  }),
}));
vi.mock("@/server/llm", () => ({ getLlm: () => ({ client: state.llm, chatModel: "c", scoreModel: "s" }) }));
vi.mock("@/server/voice/stt-env", () => ({ getStt: () => ({ transcribe: async () => ({ text: "", duration: 0, segments: [] }) }) }));

type Handler = (req: never, ctx: never) => Promise<Response>;
interface Route {
  file: string;
  method: "GET" | "POST" | "DELETE";
  kind: "candidate" | "admin" | "public";
  handler: Handler;
  /** The route takes an interview id. */
  byId?: boolean;
}

const load = async (m: Promise<unknown>, method: string) => ((await m) as Record<string, Handler>)[method];
const ROUTES: Route[] = [
  { file: "interviews", method: "POST", kind: "candidate", handler: await load(import("@/app/api/interviews/route"), "POST") },
  { file: "interviews/current", method: "GET", kind: "candidate", handler: await load(import("@/app/api/interviews/current/route"), "GET") },
  { file: "interviews/[id]/answer", method: "POST", kind: "candidate", byId: true, handler: await load(import("@/app/api/interviews/[id]/answer/route"), "POST") },
  { file: "interviews/[id]/answer-audio", method: "POST", kind: "candidate", byId: true, handler: await load(import("@/app/api/interviews/[id]/answer-audio/route"), "POST") },
  { file: "interviews/[id]/leave", method: "POST", kind: "candidate", byId: true, handler: await load(import("@/app/api/interviews/[id]/leave/route"), "POST") },
  { file: "admin/overview", method: "GET", kind: "admin", handler: await load(import("@/app/api/admin/overview/route"), "GET") },
  { file: "admin/candidates", method: "GET", kind: "admin", handler: await load(import("@/app/api/admin/candidates/route"), "GET") },
  { file: "admin/candidates/export", method: "GET", kind: "admin", handler: await load(import("@/app/api/admin/candidates/export/route"), "GET") },
  { file: "admin/candidates/[userId]", method: "DELETE", kind: "admin", handler: await load(import("@/app/api/admin/candidates/[userId]/route"), "DELETE") },
  { file: "admin/candidates/[userId]/export", method: "GET", kind: "admin", handler: await load(import("@/app/api/admin/candidates/[userId]/export/route"), "GET") },
  { file: "admin/interviews/[id]", method: "GET", kind: "admin", byId: true, handler: await load(import("@/app/api/admin/interviews/[id]/route"), "GET") },
  { file: "admin/interviews/[id]", method: "DELETE", kind: "admin", byId: true, handler: await load(import("@/app/api/admin/interviews/[id]/route"), "DELETE") },
  { file: "admin/interviews/[id]/overrides", method: "POST", kind: "admin", byId: true, handler: await load(import("@/app/api/admin/interviews/[id]/overrides/route"), "POST") },
  { file: "admin/interviews/[id]/retry", method: "POST", kind: "admin", byId: true, handler: await load(import("@/app/api/admin/interviews/[id]/retry/route"), "POST") },
  // The admin password way in: public by design, same-origin only, rate limited (admin-password.test.ts).
  { file: "admin-session", method: "POST", kind: "public", handler: await load(import("@/app/api/admin-session/route"), "POST") },
  { file: "admin-session", method: "DELETE", kind: "public", handler: await load(import("@/app/api/admin-session/route"), "DELETE") },
  { file: "health", method: "GET", kind: "public", handler: await load(import("@/app/api/health/route"), "GET") },
  { file: "visit", method: "POST", kind: "public", handler: await load(import("@/app/api/visit/route"), "POST") },
  // Auth.js's own routes (CSRF token, state and PKCE are its job); only the sign-in rate limit is ours.
  { file: "auth/[...nextauth]", method: "GET", kind: "public", handler: await load(import("@/app/api/auth/[...nextauth]/route"), "GET") },
  { file: "auth/[...nextauth]", method: "POST", kind: "public", handler: await load(import("@/app/api/auth/[...nextauth]/route"), "POST") },
];

const ADMIN_EMAIL = "admin@example.test";
const user = (n: number, email = `person${n}@example.test`): User => ({ id: `00000000-0000-4000-8000-0000000007${String(n).padStart(2, "0")}`, email, emailVerified: true, consented: true });
const ALICE = user(1);
const BOB = user(2);
const ADMIN = user(9, ADMIN_EMAIL);

let repo: MemoryInterviewRepo;
let admin: MemoryAdminRepo;
let interviewId: string;

beforeEach(async () => {
  vi.stubEnv("ADMIN_EMAILS", ADMIN_EMAIL);
  repo = new MemoryInterviewRepo();
  admin = new MemoryAdminRepo(repo);
  admin.addUser({ id: ALICE.id, email: ALICE.email });
  Object.assign(state, { repo, admin, llm: new FakeLlm(), user: null, visits: [] });
  const started = await startInterview({ repo, llm: () => ({ client: state.llm as FakeLlm, chatModel: "c", scoreModel: "s" }) }, ALICE.id, { trackId: "backend", level: "junior" });
  interviewId = started.interviewId;
});

const ORIGIN = { host: "app.test", origin: "https://app.test" };
function call(route: Route, o: { headers?: Record<string, string>; body?: string; id?: string } = {}) {
  const url = `https://app.test/api/${route.file.replace(/\[\.\.\.nextauth\]/, "session").replace("[id]", o.id ?? interviewId).replace("[userId]", ALICE.id)}`;
  const init: RequestInit = { method: route.method, headers: { ...ORIGIN, "content-type": "application/json", ...o.headers } };
  if (route.method !== "GET") init.body = o.body ?? JSON.stringify({ idempotencyKey: "security-key-0001", text: "hello", trackId: "backend", level: "junior", path: "/" });
  const req = Object.assign(new Request(url, init), { cookies: { get: () => undefined } });
  return route.handler(req as never, { params: Promise.resolve({ id: o.id ?? interviewId, userId: ALICE.id }) } as never);
}

const protectedRoutes = ROUTES.filter((r) => r.kind !== "public");
const writes = ROUTES.filter((r) => r.method !== "GET" && !r.file.startsWith("auth"));
const name = (r: Route) => `${r.method} /api/${r.file}`;
const snapshot = async () => JSON.stringify([await repo.getInterview(interviewId), await repo.listTurns(interviewId)]);

describe("every API route", () => {
  it("is listed here, method by method", async () => {
    const root = join(process.cwd(), "src", "app", "api");
    const files = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith("route.ts"));
    const found: string[] = [];
    for (const f of files) {
      const source = (await import("node:fs")).readFileSync(join(root, f), "utf8");
      const folder = relative(root, join(root, f, "..")).split(sep).join("/");
      for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"]) {
        if (new RegExp(`export (async function ${method}\\b|const ${method}\\b|const \\{[^}]*\\b${method}\\b)`).test(source)) found.push(`${method} ${folder}`);
      }
    }
    expect(found.sort()).toEqual(ROUTES.map((r) => `${r.method} ${r.file}`).sort());
  });

  it.each(protectedRoutes.map((r) => [name(r), r] as const))("%s refuses a signed-out caller", async (_n, route) => {
    const before = await snapshot();
    const res = await call(route);
    expect(res.status).toBe(route.kind === "admin" ? 404 : 401);
    expect(await snapshot()).toBe(before);
  });

  it.each(ROUTES.filter((r) => r.kind === "admin").map((r) => [name(r), r] as const))("%s is a 404 for a signed-in non-admin, the owner included", async (_n, route) => {
    state.user = ALICE;
    const before = await snapshot();
    expect((await call(route)).status).toBe(404);
    expect(await snapshot()).toBe(before);
    expect(admin.audit).toHaveLength(0);
  });

  it.each(ROUTES.filter((r) => r.kind === "candidate" && r.byId).map((r) => [name(r), r] as const))("%s will not let a second user touch someone else's interview", async (_n, route) => {
    state.user = BOB;
    const before = await snapshot();
    const body = route.file.endsWith("audio") ? undefined : JSON.stringify(route.file.endsWith("leave") ? {} : { idempotencyKey: "security-key-0002", text: "mine now" });
    let res: Response;
    if (route.file.endsWith("audio")) {
      const form = new FormData();
      form.append("idempotencyKey", "security-key-0003");
      form.append("inputMode", "voice");
      form.append("final", "1");
      form.append("parts", "1");
      const req = new Request(`https://app.test/api/interviews/${interviewId}/answer-audio`, { method: "POST", headers: ORIGIN, body: form });
      res = await route.handler(req as never, { params: Promise.resolve({ id: interviewId }) } as never);
    } else {
      res = await call(route, { body });
    }
    expect(res.status).toBe(404);
    expect(await snapshot()).toBe(before);
  });

  it("shows a second user nothing of the first user's interview", async () => {
    state.user = BOB;
    const res = await call(ROUTES[1]);
    expect(await res.json()).toEqual({ interview: null });
  });

  it.each(writes.map((r) => [name(r), r] as const))("%s refuses a request from another site", async (_n, route) => {
    state.user = route.kind === "admin" ? ADMIN : ALICE;
    const before = await snapshot();
    const foreign: Record<string, string>[] = [{ origin: "https://evil.example" }, { origin: "" }, { "sec-fetch-site": "cross-site" }];
    for (const headers of foreign) {
      const res = await call(route, { headers });
      expect(res.status).toBe(403);
      expect((await res.json()).code).toBe("cross_origin");
    }
    expect(await snapshot()).toBe(before);
    expect(state.visits).toHaveLength(0);
  });

  it.each(writes.filter((r) => !r.file.endsWith("leave") && !r.file.endsWith("audio")).map((r) => [name(r), r] as const))("%s refuses an oversized body", async (_n, route) => {
    state.user = route.kind === "admin" ? ADMIN : ALICE;
    const res = await call(route, { body: JSON.stringify({ text: "x".repeat(Math.max(70_000, MAX_VISIT_BYTES + 1)) }) });
    expect(res.status).toBe(413);
  });

  it("opening a candidate through the API is written to the audit log", async () => {
    state.user = ADMIN;
    const res = await call(ROUTES.find((r) => r.file === "admin/interviews/[id]" && r.method === "GET")!);
    expect(res.status).toBe(200);
    expect(admin.audit).toEqual([expect.objectContaining({ actorEmail: ADMIN_EMAIL, action: "view_candidate", target: interviewId, createdAt: expect.any(Date) })]);
  });
});

describe("errors", () => {
  it("share one shape with a request id that matches the header", async () => {
    for (const route of protectedRoutes) {
      const res = await call(route, { headers: { "x-request-id": "trace-abc-12345" } });
      expect(res.headers.get("content-type")).toContain("application/problem+json");
      const body = await res.json();
      expect(body).toMatchObject({ type: "about:blank", status: res.status, code: expect.any(String), title: expect.any(String), requestId: "trace-abc-12345" });
      expect(res.headers.get("x-request-id")).toBe("trace-abc-12345");
    }
    const res = await call(ROUTES[0], { headers: { "x-request-id": "bad id <script>" } });
    expect((await res.json()).requestId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("never carry stack traces, SQL or internal names", async () => {
    const boom = () => Promise.reject(new Error('relation "interviews" does not exist at select * from interviews (/src/server/db/repo.ts:12) password=hunter2'));
    state.repo = new Proxy({}, { get: () => boom });
    state.admin = new Proxy({}, { get: () => boom });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const route of protectedRoutes) {
      state.user = route.kind === "admin" ? ADMIN : ALICE;
      const text = await (await call(route, { body: route.method === "GET" ? undefined : JSON.stringify(bodyFor(route)) })).text();
      expect(text, name(route)).not.toMatch(/relation|select |\.ts\b|repo|hunter2|\bat \//i);
    }
    expect(log.mock.calls.flat().join(" ")).not.toMatch(/hunter2|select \*/);
    log.mockRestore();
  });
});

function bodyFor(route: Route) {
  if (route.file.endsWith("overrides")) return { questionId: "q", criterion: "c", newScore: 1, reason: "because" };
  if (route.file.endsWith("retry")) return { questionId: "q" };
  if (route.method === "DELETE") return { confirmEmail: ALICE.email };
  if (route.file === "interviews") return { trackId: "backend", level: "junior" };
  return { idempotencyKey: "security-key-0009", text: "hello" };
}

describe("security headers", () => {
  const csp = contentSecurityPolicy();
  const directive = (n: string) => csp.split("; ").find((d) => d.startsWith(`${n} `)) ?? "";

  it("allow what the voice needs and nothing wider", () => {
    expect(directive("worker-src")).toBe("worker-src 'self' blob:");
    for (const source of ["'wasm-unsafe-eval'", "blob:", "https://cdn.jsdelivr.net"]) expect(directive("script-src")).toContain(source);
    expect(directive("script-src")).not.toContain("'unsafe-eval'");
    for (const host of ["https://huggingface.co", "https://*.hf.co", "https://cdn.jsdelivr.net"]) expect(directive("connect-src")).toContain(host);
    expect(directive("media-src")).toContain("blob:");
    for (const d of ["frame-ancestors 'none'", "object-src 'none'", "base-uri 'self'", "default-src 'self'"]) expect(csp).toContain(d);
    expect(csp).not.toContain("*;");
  });

  it("keep the microphone and camera to this site", () => {
    const headers = Object.fromEntries(securityHeaders().map((h) => [h.key, h.value]));
    expect(headers["Permissions-Policy"]).toContain("microphone=(self)");
    expect(headers["Permissions-Policy"]).toContain("camera=(self)");
    expect(headers["X-Content-Type-Options"]).toBe("nosniff");
    expect(headers["X-Frame-Options"]).toBe("DENY");
    expect(headers["Strict-Transport-Security"]).toContain("max-age=");
    expect(securityHeaders(true).map((h) => h.key)).not.toContain("Strict-Transport-Security");
  });
});
