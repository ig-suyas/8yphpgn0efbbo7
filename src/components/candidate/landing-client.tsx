"use client";
// Small client islands for the landing page.
import * as m from "motion/react-m";
import Link from "next/link";
import { useEffect, useState } from "react";
import { api, type CandidateTurn } from "@/components/api";
import { easeBrand } from "@/lib/motion";
import { Arrow, primaryCta } from "./chrome";
import { InterviewerOrb } from "./interviewer-orb";
import type { InterviewerState } from "./stage-types";
import { useStillMotion } from "./motion";

const CYCLE: { state: InterviewerState; label: string }[] = [
  { state: "speaking", label: "Asks one question" },
  { state: "listening", label: "Listens to your answer" },
  { state: "thinking", label: "Thinks about what you said" },
  { state: "idle", label: "Waits, without a clock" },
];

/** The hero presence: slowly cycles through the interviewer's states (still under reduced motion). */
export function StageDemo() {
  const reduce = useStillMotion();
  const [i, setI] = useState(0);
  useEffect(() => {
    if (reduce) return;
    const t = setInterval(() => setI((n) => (n + 1) % CYCLE.length), 4200);
    return () => clearInterval(t);
  }, [reduce]);
  const step = reduce ? CYCLE[3] : CYCLE[i];
  return (
    <figure className="flex flex-col items-center">
      <InterviewerOrb state={step.state} size="lg" className="w-[min(22rem,78vw)] lg:w-[26rem]" />
      <figcaption aria-hidden className="mt-6 flex h-6 items-center gap-3 text-sm text-ink-soft">
        <span className="flex gap-1.5">
          {CYCLE.map((c, n) => (
            <span key={c.state} className={`h-1 rounded-full transition-all duration-300 ease-brand ${n === (reduce ? 3 : i) ? "w-4 bg-ink/60" : "w-1 bg-ink/15"}`} />
          ))}
        </span>
        <m.span key={step.label} initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ ease: easeBrand, duration: 0.4 }}>
          {step.label}
        </m.span>
      </figcaption>
    </figure>
  );
}

/** One lookup per page load, shared by the hero and the closing call to action. */
let inProgress: Promise<boolean> | null = null;
const hasInterviewInProgress = () =>
  (inProgress ??= api<{ interview: CandidateTurn | null }>("/api/interviews/current").then(
    (r) => r.ok && r.data.interview?.status === "in_progress",
  ));

/** Signed-in CTA: "Resume interview" when one is in progress, otherwise "Start interview". */
export function ResumeOrStart() {
  const [resume, setResume] = useState(false);
  useEffect(() => {
    let cancelled = false;
    void hasInterviewInProgress().then((yes) => {
      if (!cancelled && yes) setResume(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  return (
    <Link href={resume ? "/interview" : "/start"} className={`${primaryCta} min-w-[15.5rem]`}>
      {resume ? "Resume interview" : "Start interview"}
      <Arrow />
    </Link>
  );
}
