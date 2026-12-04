// Phase 10A: the landing page. Copy rules, the glass geometry, and the server-rendered markup
// (one h1, landmarks, the intro overlay, no "InterviewAI"). Privacy (noindex) is in candidate-pages.test.ts.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { glassSites, voronoi } from "@/components/landing/shatter";
import { CLOSING, FOOTER, HERO, HOW, INTRO_HINT, NAV, PRIVACY, TEAM } from "@/components/landing/copy";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("landing copy", () => {
  const all = [
    ...Object.values(HERO),
    HOW.title,
    ...HOW.chapters.flatMap((c) => [c.label, c.body]),
    ...Object.values(TEAM),
    PRIVACY.title,
    ...PRIVACY.blocks.flatMap((b) => [b.title, b.body]),
    ...Object.values(CLOSING),
    NAV.product,
    ...NAV.productLinks.flatMap((l) => [l.title, l.line]),
    ...NAV.links.map((l) => l.label),
    NAV.signIn,
    NAV.cta,
    FOOTER.note,
    ...FOOTER.groups.flatMap((g) => [g.title, ...g.links.map((l) => l.label)]),
    INTRO_HINT,
  ];

  it("uses none of the banned words, old brand or old candidate-practice lines", () => {
    const text = all.join(" \n ");
    for (const banned of [/AI-powered/i, /\bunlock/i, /seamless/i, /supercharge/i, /!/, /InterviewAI/i, /Start Practicing/i, /Ace Your/i, /For Employers/i, /\bnot just\b/i, /it's not\b/i]) {
      expect(text, String(banned)).not.toMatch(banned);
    }
    expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
  });

  it("never groups things in threes", () => {
    expect(HOW.chapters).toHaveLength(4);
    expect(PRIVACY.blocks).toHaveLength(2);
    expect(NAV.productLinks).toHaveLength(2);
    expect(FOOTER.groups).toHaveLength(2);
    for (const g of FOOTER.groups) expect(g.links).not.toHaveLength(3);
    // No "x, y and z" runs: a list of three needs two commas inside one sentence.
    for (const line of all) expect(line, line).not.toMatch(/\w[^,.]*, [^,.]+, (?:and |or )?[^,.]+/);
  });
});

describe("glass geometry", () => {
  const seeded = (seed: number) => () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  const area = (poly: [number, number][]) =>
    Math.abs(poly.reduce((s, [x, y], i) => {
      const [nx, ny] = poly[(i + 1) % poly.length];
      return s + x * ny - nx * y;
    }, 0)) / 2;

  for (const [w, h, count] of [
    [1440, 900, 48],
    [390, 844, 28],
  ]) {
    it(`${count} shards tile a ${w}x${h} screen exactly`, () => {
      const sites = glassSites(count, w, h, w * 0.3, h * 0.4, seeded(7));
      expect(sites).toHaveLength(count);
      const cells = voronoi(sites, w, h);
      expect(cells.every((c) => c.length >= 3)).toBe(true);
      expect(cells.every((c) => c.every(([x, y]) => x >= -0.01 && x <= w + 0.01 && y >= -0.01 && y <= h + 0.01))).toBe(true);
      const total = cells.reduce((s, c) => s + area(c), 0);
      expect(Math.abs(total - w * h) / (w * h)).toBeLessThan(1e-6);
    });
  }

  it("shards are smaller near the impact", () => {
    const [w, h, x, y] = [1440, 900, 720, 450];
    const sites = glassSites(48, w, h, x, y, seeded(3));
    const cells = voronoi(sites, w, h);
    const byDistance = sites.map((s, i) => ({ d: Math.hypot(s[0] - x, s[1] - y), a: area(cells[i]) })).sort((p, q) => p.d - q.d);
    const mean = (list: { a: number }[]) => list.reduce((s, c) => s + c.a, 0) / list.length;
    expect(mean(byDistance.slice(0, 12))).toBeLessThan(mean(byDistance.slice(-12)));
  });
});

describe("landing markup (server render)", () => {
  it("one h1, the landmarks, four chapters, the intro overlay and no old brand", async () => {
    vi.stubEnv("NODE_ENV", "test");
    vi.doMock("@/server/auth", () => ({
      auth: async () => {
        throw new Error("must not read the session");
      },
    }));
    const { LandingPage } = await import("@/components/landing/landing-page");
    const html = renderToStaticMarkup(createElement(LandingPage, { live: false }));
    expect(html.match(/<h1\b/g)).toHaveLength(1);
    expect(html).toContain(HERO.title);
    expect(html).toMatch(/<header\b/);
    expect(html.match(/<main\b/g)).toHaveLength(1);
    expect(html).toMatch(/<footer\b/);
    expect(html.match(/<h2\b/g)?.length).toBeGreaterThanOrEqual(4);
    expect(html.match(/data-chapter="true"/g)).toHaveLength(4);
    expect(html).toMatch(/<div id="wf-intro" data-phase="idle" aria-hidden="true">/);
    expect(html).toContain("/intro/old-landing-desktop.webp");
    expect(html).toContain("/intro/old-landing-mobile.webp");
    expect(html).toMatch(/<noscript><style>[^<]*#wf-intro\{display:none!important\}/);
    expect(html).not.toMatch(/InterviewAI|Fraunces/i);
    vi.doUnmock("@/server/auth");
  });
});
