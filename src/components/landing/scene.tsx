"use client";
// One scroll-progress driver per section. The section's progress (native scroll, never hijacked) is the
// single value every part reads; each part maps it to transform and opacity only. Parts are server
// rendered nodes, so the section's content costs no client JavaScript. Under reduced motion and
// without JavaScript the static rules (static-css.ts) pin every part to its resting state.
import { useScroll, useTransform, type MotionValue } from "motion/react";
import * as m from "motion/react-m";
import { useRef, type ReactNode } from "react";

export interface PartRule {
  /** The stretch of section progress over which the part moves. */
  range: [number, number];
  y?: [number, number];
  opacity?: [number, number];
  scale?: [number, number];
}

export interface ScenePart {
  node: ReactNode;
  rule: PartRule;
  className?: string;
}

/** enter: from the section's top reaching the bottom of the screen to its middle reaching the middle. */
const OFFSETS = {
  enter: ["start end", "center center"],
  exit: ["start start", "end start"],
  through: ["start end", "end start"],
} as const;

function Part({ progress, part }: { progress: MotionValue<number>; part: ScenePart }) {
  const { range, y = [0, 0], opacity = [1, 1], scale = [1, 1] } = part.rule;
  const ty = useTransform(progress, range, y);
  const op = useTransform(progress, range, opacity);
  const sc = useTransform(progress, range, scale);
  return (
    <m.div data-drive className={part.className} style={{ y: ty, opacity: op, scale: sc }}>
      {part.node}
    </m.div>
  );
}

export function Scene({
  id,
  labelledBy,
  className = "",
  innerClassName = "",
  offset,
  parts,
  before,
}: {
  id?: string;
  labelledBy?: string;
  className?: string;
  innerClassName?: string;
  offset: keyof typeof OFFSETS;
  parts: ScenePart[];
  /** Static content placed before the parts (not driven). */
  before?: ReactNode;
}) {
  const ref = useRef<HTMLElement>(null);
  const { scrollYProgress } = useScroll({ target: ref, offset: [...OFFSETS[offset]] });
  return (
    <section ref={ref} id={id} aria-labelledby={labelledBy} className={className}>
      {before}
      <div className={innerClassName}>
        {parts.map((p, i) => (
          <Part key={i} progress={scrollYProgress} part={p} />
        ))}
      </div>
    </section>
  );
}
