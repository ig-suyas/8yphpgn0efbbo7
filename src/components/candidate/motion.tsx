"use client";
// Candidate-side motion. One easing curve (easeBrand), each reveal plays once per page load, and
// everything is static under prefers-reduced-motion. LazyMotion + `m` keeps the landing bundle small.
import { LazyMotion, MotionConfig } from "motion/react";
import * as m from "motion/react-m";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { duration, easeBrand } from "@/lib/motion";

/** Effects already played in this page load (client only). */
const played = new Set<string>();

function usePlayOnce(key: string): boolean {
  const [first] = useState(() => !played.has(key));
  useEffect(() => {
    played.add(key);
  }, [key]);
  return first;
}

const REDUCE = "(prefers-reduced-motion: reduce)";
const subscribeReduce = (cb: () => void) => {
  const mq = window.matchMedia(REDUCE);
  mq.addEventListener("change", cb);
  return () => mq.removeEventListener("change", cb);
};

/**
 * prefers-reduced-motion, hydration-safe: false on the server and during hydration, then the real
 * value (motion's useReducedMotion reads it on the first client render, which mismatches the HTML).
 */
export function useStillMotion(): boolean {
  return useSyncExternalStore(subscribeReduce, () => window.matchMedia(REDUCE).matches, () => false);
}

/** Animation features arrive in their own chunk after hydration (a few milliseconds later). */
const loadFeatures = () => import("./motion-features").then((mod) => mod.default);

export function CandidateMotion({ children }: { children: ReactNode }) {
  return (
    <LazyMotion features={loadFeatures} strict>
      <MotionConfig reducedMotion="user" transition={{ ease: easeBrand, duration: duration.slow }}>
        {children}
      </MotionConfig>
    </LazyMotion>
  );
}

/** The landing hero: words rise in one after another, once per page load. */
export function RevealWords({ id, text, className, delay = 0 }: { id: string; text: string; className?: string; delay?: number }) {
  const first = usePlayOnce(`words:${id}`);
  const words = text.split(" ");
  return (
    <span className={className}>
      {words.map((w, i) => (
        <span key={`${w}-${i}`} className="inline-block overflow-hidden pb-[0.08em] align-bottom">
          <m.span
            className="inline-block"
            initial={first ? { y: "105%", opacity: 0 } : false}
            animate={{ y: 0, opacity: 1 }}
            transition={{ ease: easeBrand, duration: 0.8, delay: delay + i * 0.06 }}
          >
            {w}
          </m.span>
          {i < words.length - 1 ? " " : null}
        </span>
      ))}
    </span>
  );
}

/** One-time fade-up on mount (hero supporting copy). */
export function Reveal({ id, children, delay = 0, className }: { id: string; children: ReactNode; delay?: number; className?: string }) {
  const first = usePlayOnce(`reveal:${id}`);
  return (
    <m.div
      className={className}
      initial={first ? { opacity: 0, y: 14 } : false}
      animate={{ opacity: 1, y: 0 }}
      transition={{ ease: easeBrand, duration: duration.slow, delay }}
    >
      {children}
    </m.div>
  );
}

/** Fade-up once when scrolled into view. */
export function InView({ children, className, delay = 0, as = "div" }: { children: ReactNode; className?: string; delay?: number; as?: "div" | "li" | "section" }) {
  const Comp = as === "li" ? m.li : as === "section" ? m.section : m.div;
  return (
    <Comp
      className={className}
      initial={{ opacity: 0, y: 18 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, margin: "0px 0px -8% 0px" }}
      transition={{ ease: easeBrand, duration: duration.slow, delay }}
    >
      {children}
    </Comp>
  );
}
