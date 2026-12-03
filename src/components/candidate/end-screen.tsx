// Calm end screens: the interview is complete, or the session ended after inactivity.
// Neither shows a result, a score or any judgment.
import Link from "next/link";
import type { ReactNode } from "react";
import { secondaryCta } from "./chrome";

export const DONE_TITLE = "Thank you, the team will be in touch.";
export const ENDED_TITLE = "This session has ended. Thank you.";

/** The interviewer at rest: a still version of the stage. */
function RestingMark() {
  return (
    <svg aria-hidden viewBox="0 0 96 96" className="size-20">
      <defs>
        <radialGradient id="rest-body" cx="36%" cy="30%" r="75%">
          <stop offset="0%" stopColor="#f4f6f2" />
          <stop offset="55%" stopColor="#dce5dc" />
          <stop offset="100%" stopColor="#c6d3c7" />
        </radialGradient>
      </defs>
      <circle cx="48" cy="48" r="45" fill="none" stroke="#10231c" strokeOpacity="0.1" />
      <circle cx="48" cy="48" r="30" fill="url(#rest-body)" />
      <circle cx="48" cy="48" r="9" fill="#ff6b4a" fillOpacity="0.9" />
    </svg>
  );
}

export function EndScreen({ kind, actions }: { kind: "done" | "ended"; actions?: ReactNode }) {
  return (
    <section className="mx-auto flex w-full max-w-[640px] flex-1 flex-col items-start justify-center px-6 py-20 sm:py-28">
      <RestingMark />
      <h1 className="mt-10 font-display text-3xl font-medium tracking-tight text-ink sm:text-4xl">{kind === "done" ? DONE_TITLE : ENDED_TITLE}</h1>
      <p className="mt-5 max-w-[34rem] text-lg leading-relaxed text-ink-soft">
        {kind === "done"
          ? "Your answers are saved. A person on the review team reads them, and there is nothing else you need to do. You can close this page."
          : "The interview was inactive for a while, so it was closed. You can close this page."}
      </p>
      <div className="mt-10 flex flex-wrap items-center gap-3">
        {actions ?? (
          <Link href="/" className={secondaryCta}>
            Back to home
          </Link>
        )}
      </div>
    </section>
  );
}
