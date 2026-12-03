"use client";
// Admin motion: one shared easing curve (easeBrand), each effect plays once per page load,
// and everything respects prefers-reduced-motion.
import { animate, motion, MotionConfig, useReducedMotion } from "motion/react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { duration, easeBrand } from "@/lib/motion";

/** Effects already played in this page load (client only; set after mount so SSR stays deterministic). */
const played = new Set<string>();

function usePlayOnce(key: string): boolean {
  // Fixed at mount: true on the first mount of this key in this page load.
  const [first] = useState(() => !played.has(key));
  useEffect(() => {
    played.add(key);
  }, [key]);
  return first;
}

export function AdminMotion({ children }: { children: ReactNode }) {
  return (
    <MotionConfig reducedMotion="user" transition={{ ease: easeBrand, duration: duration.slow }}>
      {children}
    </MotionConfig>
  );
}

/** One-time fade-up reveal (the overview hero). */
export function Reveal({ id, children, delay = 0, className }: { id: string; children: ReactNode; delay?: number; className?: string }) {
  const first = usePlayOnce(`reveal:${id}`);
  return (
    <motion.div
      className={className}
      initial={first ? { opacity: 0, y: 14 } : false}
      animate={{ opacity: 1, y: 0 }}
      transition={{ ease: easeBrand, duration: duration.slow, delay }}
    >
      {children}
    </motion.div>
  );
}

/** Number that counts up from 0 on first load. The final value is in the markup for no-JS and print. */
export function CountUp({ id, value, format = (n) => Math.round(n).toLocaleString("en-US") }: { id: string; value: number; format?: (n: number) => string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const first = usePlayOnce(`count:${id}`);
  const reduce = useReducedMotion();
  useEffect(() => {
    const el = ref.current;
    if (!el || !first || reduce || value === 0) return;
    const controls = animate(0, value, {
      duration: 0.9,
      ease: easeBrand,
      onUpdate: (v) => {
        el.textContent = format(v);
      },
    });
    return () => controls.stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- format is a pure formatter
  }, [first, reduce, value]);
  return (
    <span ref={ref} className="tnum">
      {format(value)}
    </span>
  );
}

/** Staggered row reveal on the first load of a list only. Renders a <tr>. */
export function StaggerRow({ list, index, children, className }: { list: string; index: number; children: ReactNode; className?: string }) {
  const first = usePlayOnce(`rows:${list}`);
  const animateIt = first && index < 14;
  return (
    <motion.tr
      className={className}
      initial={animateIt ? { opacity: 0, y: 6 } : false}
      animate={{ opacity: 1, y: 0 }}
      transition={{ ease: easeBrand, duration: duration.base, delay: animateIt ? 0.05 + index * 0.035 : 0 }}
    >
      {children}
    </motion.tr>
  );
}

/** Same stagger for card lists (renders an <li>). */
export function StaggerItem({ list, index, children, className }: { list: string; index: number; children: ReactNode; className?: string }) {
  const first = usePlayOnce(`items:${list}`);
  const animateIt = first && index < 14;
  return (
    <motion.li
      className={className}
      initial={animateIt ? { opacity: 0, y: 6 } : false}
      animate={{ opacity: 1, y: 0 }}
      transition={{ ease: easeBrand, duration: duration.base, delay: animateIt ? 0.05 + index * 0.035 : 0 }}
    >
      {children}
    </motion.li>
  );
}
