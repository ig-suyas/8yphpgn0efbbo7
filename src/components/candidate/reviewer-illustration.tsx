"use client";
// "What a reviewer sees": an abstract, hand-built SVG of a report page. Lines stand in for text; there
// are no numbers, names or real data. Parts draw in once when scrolled into view.
import * as m from "motion/react-m";
import { easeBrand } from "@/lib/motion";

const INK = "#10231c";
const LINE = "#e3ded5";
const STONE = "#8a948c";
const SAGE = "#dce5dc";
const SAGE_INK = "#2d4a3a";
const CORAL = "#ff6b4a";
const CORAL_WASH = "#fdebe5";

const grow = (delay: number) => ({
  initial: { scaleX: 0 },
  whileInView: { scaleX: 1 },
  viewport: { once: true, margin: "0px 0px -15% 0px" },
  transition: { ease: easeBrand, duration: 0.9, delay },
  style: { transformBox: "fill-box" as const, transformOrigin: "left center" },
});

const fade = (delay: number) => ({
  initial: { opacity: 0, y: 8 },
  whileInView: { opacity: 1, y: 0 },
  viewport: { once: true, margin: "0px 0px -15% 0px" },
  transition: { ease: easeBrand, duration: 0.7, delay },
});

export function ReviewerIllustration({ className = "" }: { className?: string }) {
  const bars = [0.78, 0.56, 0.9, 0.64];
  return (
    <svg viewBox="0 0 520 440" role="img" aria-label="An abstract drawing of a report page: a question, a highlighted quote from the answer, criteria bars, and a reviewer's check mark stamped on the corner." className={className}>
      {/* Page behind, slightly turned. */}
      <rect x="92" y="34" width="360" height="380" rx="16" fill="#ece8e1" stroke={LINE} transform="rotate(-3 272 224)" />

      <m.g {...fade(0)}>
        {/* Main page. */}
        <rect x="80" y="26" width="360" height="388" rx="16" fill="#fff" stroke={LINE} />

        {/* Header: candidate placeholder and meta lines. */}
        <circle cx="120" cy="70" r="16" fill={SAGE} />
        <rect x="146" y="60" width="120" height="8" rx="4" fill={INK} fillOpacity="0.75" />
        <rect x="146" y="76" width="76" height="6" rx="3" fill={STONE} fillOpacity="0.55" />
        <rect x="104" y="106" width="312" height="1" fill={LINE} />

        {/* Question title and two lines of text. */}
        <rect x="104" y="128" width="208" height="9" rx="4.5" fill={INK} fillOpacity="0.8" />
        <rect x="104" y="148" width="290" height="6" rx="3" fill={STONE} fillOpacity="0.45" />
        <rect x="104" y="162" width="236" height="6" rx="3" fill={STONE} fillOpacity="0.45" />
      </m.g>

      {/* Evidence quote: a pale coral wash with a coral rule and quote mark. */}
      <m.g {...fade(0.25)}>
        <m.rect x="104" y="186" width="312" height="62" rx="8" fill={CORAL_WASH} {...grow(0.35)} />
        <rect x="104" y="186" width="3" height="62" rx="1.5" fill={CORAL} />
        <path d="M124 204c-4 0-6 3-6 6s2 5 5 5c0 3-2 5-4 6M138 204c-4 0-6 3-6 6s2 5 5 5c0 3-2 5-4 6" fill="none" stroke={CORAL} strokeWidth="2" strokeLinecap="round" />
        <rect x="152" y="203" width="232" height="6" rx="3" fill="#a6402a" fillOpacity="0.45" />
        <rect x="152" y="217" width="190" height="6" rx="3" fill="#a6402a" fillOpacity="0.45" />
        <rect x="152" y="231" width="120" height="6" rx="3" fill="#a6402a" fillOpacity="0.3" />
      </m.g>

      {/* Criteria: label line, track, and a fill. No numbers. */}
      {bars.map((w, i) => {
        const y = 276 + i * 28;
        return (
          <g key={i}>
            <rect x="104" y={y} width={[64, 82, 58, 74][i]} height="6" rx="3" fill={STONE} fillOpacity="0.55" />
            <rect x="206" y={y - 1} width="190" height="8" rx="4" fill="#ece8e1" />
            <m.rect x="206" y={y - 1} width={190 * w} height="8" rx="4" fill={SAGE_INK} fillOpacity="0.85" {...grow(0.5 + i * 0.12)} />
          </g>
        );
      })}

      {/* The human reviewer: a round stamp with a check, over the page corner. */}
      <m.g {...fade(1)}>
        <circle cx="430" cy="372" r="34" fill={INK} />
        <circle cx="430" cy="372" r="27" fill="none" stroke="#f6f3ee" strokeOpacity="0.3" strokeDasharray="2 4" />
        <m.path
          d="M416 372l9 9 19-21"
          fill="none"
          stroke="#f6f3ee"
          strokeWidth="3"
          strokeLinecap="round"
          strokeLinejoin="round"
          initial={{ pathLength: 0 }}
          whileInView={{ pathLength: 1 }}
          viewport={{ once: true }}
          transition={{ ease: easeBrand, duration: 0.7, delay: 1.25 }}
        />
      </m.g>
    </svg>
  );
}
