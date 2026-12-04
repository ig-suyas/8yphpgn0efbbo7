"use client";
// Toasts: short confirmations in one polite live region, bottom centre on phones and bottom right on
// wide screens. They leave after a few seconds; nothing important lives only in a toast.
import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";

export type ToastTone = "neutral" | "ok" | "danger";
interface ToastItem {
  id: number;
  text: string;
  tone: ToastTone;
}

const ToastContext = createContext<((text: string, tone?: ToastTone) => void) | null>(null);

const toneClass: Record<ToastTone, string> = {
  neutral: "bg-ink text-paper",
  ok: "bg-ink text-paper",
  danger: "bg-danger text-white",
};

export function ToastProvider({ children, duration = 4200 }: { children: ReactNode; duration?: number }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const next = useRef(1);
  const push = useCallback(
    (text: string, tone: ToastTone = "neutral") => {
      const id = next.current++;
      setItems((list) => [...list.slice(-2), { id, text, tone }]);
      window.setTimeout(() => setItems((list) => list.filter((t) => t.id !== id)), duration);
    },
    [duration],
  );
  const value = useMemo(() => push, [push]);
  return (
    <ToastContext.Provider value={value}>
      {children}
      <div role="status" aria-live="polite" className="pointer-events-none fixed inset-x-4 bottom-4 z-50 flex flex-col items-center gap-2 sm:inset-x-auto sm:right-6 sm:items-end">
        {items.map((t) => (
          <p key={t.id} className={`page-fade pointer-events-auto max-w-sm rounded-md px-4 py-3 text-small font-semibold shadow-md ${toneClass[t.tone]}`}>
            {t.text}
          </p>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

/** `const toast = useToast(); toast("Saved.")`. Outside a provider it does nothing. */
export function useToast(): (text: string, tone?: ToastTone) => void {
  return useContext(ToastContext) ?? (() => {});
}
