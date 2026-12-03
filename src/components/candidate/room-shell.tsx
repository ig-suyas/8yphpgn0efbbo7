"use client";
// App-shell frame for the interview room: exactly the visible viewport, on every screen size.
// On phones the on-screen keyboard shrinks the visual viewport; tracking window.visualViewport keeps
// the answer box pinned just above the keyboard (iOS ignores interactive-widget, so dvh alone is not enough).
import { useEffect, useRef, type ReactNode } from "react";

export function RoomShell({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const vv = window.visualViewport;
    const el = ref.current;
    if (!vv || !el) return;
    const update = () => {
      el.style.setProperty("--vvh", `${Math.round(vv.height)}px`);
      el.style.setProperty("--vvt", `${Math.max(0, Math.round(vv.offsetTop))}px`);
    };
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
    };
  }, []);
  return (
    <div ref={ref} className="fixed inset-x-0 top-[var(--vvt,0px)] flex h-[var(--vvh,100dvh)] flex-col overflow-hidden bg-paper">
      {children}
    </div>
  );
}
