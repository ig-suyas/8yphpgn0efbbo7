"use client";
// The glass intro: on every visit to "/", the earlier front end covers the screen as a picture until
// the visitor taps, clicks, scrolls, swipes or presses a key (or 10 seconds pass); then it cracks at
// that point and breaks away, and the new hero rises in as the shards clear.
// - The overlay is in the server HTML with its critical CSS inline, so the new site never flashes first;
//   the real page is fully rendered underneath (SEO, accessibility, LCP). <noscript> CSS hides it.
// - Page scroll is locked by CSS while the overlay exists (html:has(#wf-intro)) and released when it is
//   removed from the DOM at the end.
// - aria-hidden, never focusable, never traps focus: Tab also breaks the glass and moves on as normal.
// - The breaking code (shatter.ts) is a dynamic import, fetched after hydration.
// - Reduced motion: a 300 ms fade instead of the break.
import { useEffect, useRef, useState } from "react";
import { INTRO_HINT } from "./copy";

type Phase = "idle" | "crack" | "break" | "clear" | "done";

const CRACK_MS = 150; // keep equal to CRACK_MS in shatter.ts (not imported: that would load it early)
const AUTO_MS = 10_000;
const KEYS = new Set(["Enter", " ", "ArrowDown", "PageDown"]);

/** Critical CSS, inline in the HTML: cover the screen, lock the page while the glass is up. */
const CRITICAL = `
#wf-intro{position:fixed;inset:0;z-index:100;height:100vh;height:100svh;overflow:hidden;background:#f5f3ee;touch-action:none;cursor:pointer;-webkit-tap-highlight-color:transparent;user-select:none}
#wf-intro[data-phase=break],#wf-intro[data-phase=clear]{background:transparent}
#wf-intro[data-phase=clear]{pointer-events:none}
#wf-intro picture,#wf-intro img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;object-position:50% 50%}
html:has(#wf-intro),html:has(#wf-intro) body{overflow:hidden;overscroll-behavior:none}
#wf-intro .wf-hint{transition:opacity .2s ease}
#wf-intro:not([data-phase=idle]) .wf-hint{opacity:0}
`;

export function GlassIntro() {
  const [phase, setPhase] = useState<Phase>("idle");
  const root = useRef<HTMLDivElement>(null);
  const img = useRef<HTMLImageElement>(null);

  useEffect(() => {
    const el = root.current;
    const picture = img.current;
    if (!el || !picture) return;
    const timers: number[] = [];
    let stop: (() => void) | undefined;
    let cancelled = false;

    // Always start the visit at the top: the hero is what the glass breaks into. Restored on leaving.
    const restoration = history.scrollRestoration;
    history.scrollRestoration = "manual";

    // A link straight to a section (/#how) skips the intro; the hero still reveals.
    if (window.location.hash) {
      const t = window.setTimeout(() => setPhase("done"), 0);
      return () => {
        clearTimeout(t);
        history.scrollRestoration = restoration;
      };
    }
    window.scrollTo(0, 0);

    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const mobile = window.matchMedia("(max-width: 767px)").matches;
    const load = reduce ? null : import("./shatter");

    let fired = false;
    const fire = (x?: number, y?: number) => {
      if (fired || cancelled) return;
      fired = true;
      detach();
      const w = el.clientWidth;
      const h = el.clientHeight;
      const px = x ?? w / 2;
      const py = y ?? h / 2;

      if (reduce || !load) {
        setPhase("clear");
        el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 300, easing: "ease-out", fill: "forwards" });
        timers.push(window.setTimeout(() => setPhase("done"), 300));
        return;
      }
      setPhase("crack");
      timers.push(window.setTimeout(() => setPhase((p) => (p === "crack" ? "break" : p)), CRACK_MS));
      void load
        .then(({ shatter }) => {
          if (cancelled) return;
          stop = shatter(el, picture, {
            x: px,
            y: py,
            count: mobile ? 28 : 48,
            onClear: () => setPhase("clear"),
            onDone: () => setPhase("done"),
          });
        })
        .catch(() => setPhase("done"));
    };

    const onPointer = (e: PointerEvent) => fire(e.clientX, e.clientY);
    const onClick = (e: MouseEvent) => fire(e.clientX, e.clientY);
    const onWheel = () => fire();
    const onTouch = (e: TouchEvent) => {
      const t = e.touches[0] ?? e.changedTouches[0];
      fire(t?.clientX, t?.clientY);
    };
    const onKey = (e: KeyboardEvent) => {
      if (KEYS.has(e.key)) {
        if (e.target === document.body || e.target === document.documentElement) e.preventDefault();
        fire();
      } else if (e.key === "Tab") {
        fire();
      }
    };
    const opts = { capture: true } as const;
    window.addEventListener("pointerdown", onPointer, opts);
    window.addEventListener("click", onClick, opts);
    window.addEventListener("wheel", onWheel, { capture: true, passive: true });
    window.addEventListener("touchmove", onTouch, { capture: true, passive: true });
    window.addEventListener("keydown", onKey, opts);
    const auto = window.setTimeout(() => fire(), AUTO_MS);
    el.dataset.ready = "1"; // listening (QA waits for this)
    function detach() {
      clearTimeout(auto);
      window.removeEventListener("pointerdown", onPointer, opts);
      window.removeEventListener("click", onClick, opts);
      window.removeEventListener("wheel", onWheel, opts);
      window.removeEventListener("touchmove", onTouch, opts);
      window.removeEventListener("keydown", onKey, opts);
    }
    return () => {
      cancelled = true;
      history.scrollRestoration = restoration;
      detach();
      timers.forEach((t) => clearTimeout(t));
      stop?.();
    };
  }, []);

  if (phase === "done") return null;
  return (
    <div id="wf-intro" ref={root} data-phase={phase} aria-hidden="true">
      <style>{CRITICAL}</style>
      <picture>
        <source media="(max-width: 767px)" srcSet="/intro/old-landing-mobile.webp" />
        <img ref={img} src="/intro/old-landing-desktop.webp" alt="" decoding="async" fetchPriority="high" draggable={false} />
      </picture>
      <p className="wf-hint pointer-events-none absolute inset-x-0 bottom-[max(1.25rem,env(safe-area-inset-bottom))] flex justify-center">
        <span className="rounded-pill bg-ink px-4 py-2 text-caption font-semibold text-paper">{INTRO_HINT}</span>
      </p>
    </div>
  );
}
