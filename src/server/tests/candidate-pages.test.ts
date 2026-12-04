// Candidate front end: privacy (noindex metadata, X-Robots-Tag header, robots.txt), the dev preview
// answering 404 in production, /start never offering DSA, and the done screen showing no result.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { devGate, isDevPreviewPublic } from "@/server/admin/gate";
import { X_ROBOTS_TAG } from "@/lib/site";

const NOT_FOUND = "NEXT_HTTP_ERROR_FALLBACK;404";

async function digestOf(fn: () => unknown): Promise<string> {
  try {
    await fn();
    return "rendered";
  } catch (e) {
    return (e as { digest?: string }).digest ?? String(e);
  }
}

// next/font is a compiler feature; in tests it is a plain stub.
vi.mock("next/font/google", () => {
  const font = () => ({ className: "font", variable: "--font", style: {} });
  return { Fraunces: font, Inter: font, Roboto: font };
});

/** Pages import server actions, which import Auth.js. Throw if anything reads a session. */
const noSession = () =>
  vi.doMock("@/server/auth", () => ({
    auth: async () => {
      throw new Error("must not read the session");
    },
    signIn: async () => {},
    signOut: async () => {},
  }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.doUnmock("@/server/auth");
  vi.resetModules();
});

describe("the site is private", () => {
  it("root metadata says noindex, nofollow", async () => {
    const { metadata } = await import("@/app/layout");
    const robots = metadata.robots as { index: boolean; follow: boolean; googleBot: { index: boolean; follow: boolean } };
    expect(robots.index).toBe(false);
    expect(robots.follow).toBe(false);
    expect(robots.googleBot).toEqual({ index: false, follow: false });
  });

  it("every path gets an X-Robots-Tag: noindex, nofollow header", async () => {
    const config = (await import("../../../next.config")).default;
    const rules = await config.headers!();
    const all = rules.find((r) => r.source === "/:path*");
    expect(all?.headers).toContainEqual({ key: "X-Robots-Tag", value: X_ROBOTS_TAG });
    expect(X_ROBOTS_TAG).toMatch(/noindex/);
    expect(X_ROBOTS_TAG).toMatch(/nofollow/);
  });

  it("the proxy also tags its own responses", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("src/proxy.ts", "utf8");
    expect(src).toMatch(/auth\(async \(req\) => tagged\(await decide\(req\)\)\)/);
    expect(src).toMatch(/headers\.set\("X-Robots-Tag", X_ROBOTS_TAG\)/);
  });

  it("robots.txt disallows everything", async () => {
    const robots = (await import("@/app/robots")).default();
    const rules = Array.isArray(robots.rules) ? robots.rules : [robots.rules];
    expect(rules).toEqual([{ userAgent: "*", disallow: "/" }]);
    expect(robots.sitemap).toBeUndefined();
  });
});

describe("dev candidate preview", () => {
  // Runs first: React picks its JSX runtime from NODE_ENV on first load and Node caches it.
  it("renders outside production with fixtures only (no session read)", async () => {
    vi.stubEnv("NODE_ENV", "test");
    noSession();
    const { default: Page } = await import("@/app/dev/candidate-preview/page");
    for (const view of ["landing", "signin", "start", "room", "thinking", "retry", "ended", "done"]) {
      expect(await digestOf(() => Page({ searchParams: Promise.resolve({ view }) })), view).toBe("rendered");
    }
  });

  it("returns 404 when NODE_ENV is production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    noSession();
    const { default: Page } = await import("@/app/dev/candidate-preview/page");
    expect(await digestOf(() => Page({ searchParams: Promise.resolve({ view: "room" }) }))).toBe(NOT_FOUND);
  });

  it("the proxy gate opens it only outside production", () => {
    expect(devGate("/dev/candidate-preview", "production")).toBe("not_found_page");
    expect(devGate("/dev/candidate-preview", "development")).toBe("next");
    expect(isDevPreviewPublic("/dev/candidate-preview", "production")).toBe(false);
    expect(devGate("/dev/anything-else", "development")).toBeNull();
  });
});

describe("/start", () => {
  it("never offers DSA", async () => {
    const { startTracks } = await import("@/app/start/tracks");
    const tracks = startTracks();
    expect(tracks.map((t) => t.id)).toEqual(expect.arrayContaining(["frontend", "backend", "fullstack", "behavioral", "resume", "devops"]));
    expect(tracks.map((t) => t.id)).not.toContain("dsa");

    const { StartView } = await import("@/components/candidate/start-view");
    const html = renderToStaticMarkup(
      createElement(StartView, {
        tracks,
        trackId: "frontend",
        level: "junior",
        resumeText: "",
        busy: false,
        problem: null,
        active: false,
        onTrack: () => {},
        onLevel: () => {},
        onResume: () => {},
        onSubmit: () => {},
      }),
    );
    expect(html).not.toMatch(/dsa|Data Structures|Algorithms/i);
    expect(html).toContain("Front-end");
    // The fairness line from the demo notice, and the "what to expect" facts.
    expect(html).toContain("To keep this fair, the page records when it loses focus and when text is pasted. Only the review team sees this.");
    expect(html).toMatch(/30 to 45 minutes/);
    expect(html).toMatch(/cannot be paused/);
  });
});

describe("end screens", () => {
  it("/done thanks the candidate and shows no result or score", async () => {
    vi.stubEnv("NODE_ENV", "test");
    noSession();
    const { default: DonePage } = await import("@/app/done/page");
    const html = renderToStaticMarkup(DonePage());
    const visible = html.replace(/<[^>]+>/g, " ");
    expect(visible).toContain("Thank you, the team will be in touch.");
    expect(visible).not.toMatch(/\b(score|scored|result|results|passed|failed|rating|grade|percent)\b|%|\d+\s*(\/|out of)\s*\d+/i);
  });
});
