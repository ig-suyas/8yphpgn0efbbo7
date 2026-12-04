// The landing's interviewer orb: a landing-only copy of the room's InterviewerOrb, redrawn in flat
// colours from the shared tokens (the room orb uses radial gradients and the old coral, and its
// behaviour must not change). CSS keyframes only, transform and opacity, so it costs no JavaScript.
// data-state picks the motion: idle breathes, speaking pulses the core, listening leans in, thinking
// ripples the rings. Under reduced motion it is a still disc.

export type OrbState = "idle" | "speaking" | "listening" | "thinking";

export function LandingOrb({ state = "idle", className = "" }: { state?: OrbState; className?: string }) {
  return (
    <div aria-hidden data-orb data-state={state} className={`wf-orb relative aspect-square ${className}`}>
      <span className="wf-orb-halo absolute inset-0 rounded-full bg-accent-wash" />
      <span className="wf-orb-ring absolute inset-[9%] rounded-full border border-ink/12" />
      <span className="wf-orb-ring wf-orb-ring-2 absolute inset-[16%] rounded-full border border-ink/10" />
      <span className="wf-orb-body absolute inset-[24%] rounded-full border border-line bg-paper-raised">
        <span className="wf-orb-core absolute inset-[30%] rounded-full bg-accent" />
      </span>
    </div>
  );
}
