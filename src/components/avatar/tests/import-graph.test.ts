// three.js must never be imported by the landing, sign-in or start pages, and on the interview page
// only behind a dynamic import (its own lazy chunk). This walks the real source import graph from each
// page (and the root layout), following static and dynamic imports, skipping type-only imports.
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const SRC = join(ROOT, "src");

interface Edge {
  spec: string;
  dynamic: boolean;
}

function importsOf(file: string): Edge[] {
  const code = readFileSync(file, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
  const edges: Edge[] = [];
  // import x from "y" / import "y" / export ... from "y"   (not `import type` / `export type`)
  for (const m of code.matchAll(/^\s*(import|export)\s+(type\s+)?(?:[^'"]*?\sfrom\s+)?["']([^"']+)["']/gm)) {
    if (m[2]) continue;
    edges.push({ spec: m[3], dynamic: false });
  }
  for (const m of code.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g)) edges.push({ spec: m[1], dynamic: true });
  return edges;
}

function resolveLocal(from: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = join(SRC, spec.slice(2));
  else if (spec.startsWith(".")) base = resolve(dirname(from), spec);
  else return null;
  for (const c of [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")]) {
    if (existsSync(c) && statSync(c).isFile()) return c;
  }
  return null;
}

const isThree = (spec: string) => spec === "three" || spec.startsWith("three/");

/** Every local file and package reachable from `entries`; `staticOnly` ignores dynamic imports. */
function walk(entries: string[], staticOnly: boolean) {
  const files = new Set<string>();
  const packages = new Set<string>();
  const stack = entries.map((e) => join(ROOT, e));
  while (stack.length) {
    const f = stack.pop() as string;
    if (files.has(f)) continue;
    files.add(f);
    for (const e of importsOf(f)) {
      if (staticOnly && e.dynamic) continue;
      const local = resolveLocal(f, e.spec);
      if (local) stack.push(local);
      else if (!e.spec.startsWith(".") && !e.spec.startsWith("@/")) packages.add(e.spec);
    }
  }
  return { files: [...files].map((f) => relative(ROOT, f).replace(/\\/g, "/")), packages: [...packages] };
}

const LAYOUT = "src/app/layout.tsx";

describe("three.js stays off the public pages", () => {
  for (const [name, page] of [
    ["landing", "src/app/page.tsx"],
    ["sign-in", "src/app/sign-in/page.tsx"],
    ["start", "src/app/start/page.tsx"],
  ] as const) {
    it(`${name}: no path (static or dynamic) reaches three or the avatar renderer`, () => {
      const g = walk([LAYOUT, page], false);
      expect(g.files.length).toBeGreaterThan(3);
      expect(g.packages.filter(isThree)).toEqual([]);
      expect(g.files.filter((f) => f.startsWith("src/components/avatar/"))).toEqual([]);
      expect(g.files).not.toContain("src/components/candidate/interviewer-stage.tsx");
    });
  }

  it("interview page: three is reachable only through a dynamic import (the walker really finds it)", () => {
    const all = walk([LAYOUT, "src/app/interview/page.tsx"], false);
    expect(all.packages.filter(isThree).length).toBeGreaterThan(0);
    expect(all.files).toContain("src/components/avatar/renderer/index.ts");
    const eager = walk([LAYOUT, "src/app/interview/page.tsx"], true);
    expect(eager.packages.filter(isThree)).toEqual([]);
    expect(eager.files).not.toContain("src/components/avatar/avatar-canvas.tsx");
    expect(eager.files).toContain("src/components/candidate/interviewer-stage.tsx");
  });

  it("the avatar's pure logic never imports three or React", () => {
    const g = walk(["src/components/avatar/logic/pose.ts", "src/components/avatar/logic/speech.ts", "src/components/avatar/logic/timing.ts", "src/components/avatar/logic/smoothing.ts", "src/components/avatar/logic/support.ts"], false);
    expect(g.packages).toEqual([]);
  });
});
