"use client";
// A soft level indicator for the candidate's own microphone: five rounded bars that rise with the
// voice. It shows that sound arrives, never what was said. Updated straight on the DOM from the level
// store (~30 Hz) so the room does not re-render. Functional feedback, so it still moves under reduced
// motion, but without easing.
import { useEffect, useRef } from "react";
import type { LevelStore } from "./logic/level";

const WEIGHTS = [0.55, 0.8, 1, 0.8, 0.55];

export function LevelMeter({ store, value, size = "md", label = "Microphone level" }: { store?: LevelStore; value?: number; size?: "sm" | "md"; label?: string }) {
  const bars = useRef<(HTMLSpanElement | null)[]>([]);

  useEffect(() => {
    const paint = (v: number) => {
      const level = Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0));
      bars.current.forEach((el, i) => {
        if (!el) return;
        // A floor keeps the bars visible as calm dots when the room is quiet.
        el.style.transform = `scaleY(${Math.max(0.18, Math.min(1, level * 2.2 * WEIGHTS[i]))})`;
      });
    };
    if (!store) {
      paint(value ?? 0);
      return;
    }
    paint(store.get());
    return store.subscribe(() => paint(store.get()));
  }, [store, value]);

  const h = size === "sm" ? "h-5" : "h-8";
  return (
    <span role="img" aria-label={label} className={`inline-flex ${h} items-center gap-[3px]`}>
      {WEIGHTS.map((_, i) => (
        <span
          key={i}
          ref={(el) => {
            bars.current[i] = el;
          }}
          className={`block h-full ${size === "sm" ? "w-[3px]" : "w-1"} origin-center rounded-full bg-sage-ink/80 transition-transform duration-75 ease-out motion-reduce:transition-none`}
          style={{ transform: "scaleY(0.18)" }}
        />
      ))}
    </span>
  );
}
