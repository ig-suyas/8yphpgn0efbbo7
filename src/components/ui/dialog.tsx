"use client";
// Modal dialog on the native <dialog> element: showModal() gives the focus trap, Escape and the inert
// page for free. The first action gets focus unless `initialFocus` names another element id.
import { useEffect, useId, useRef, type ReactNode } from "react";

interface DialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: ReactNode;
  children?: ReactNode;
  /** Buttons, right-aligned on wide screens, stacked on phones. */
  actions?: ReactNode;
  initialFocus?: string;
}

export function Dialog({ open, onClose, title, description, children, actions, initialFocus }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descId = useId();

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) {
      if (typeof el.showModal === "function") el.showModal();
      else el.setAttribute("open", "");
      const target = initialFocus ? el.querySelector<HTMLElement>(`#${CSS.escape(initialFocus)}`) : null;
      target?.focus();
    } else if (!open && el.open) {
      el.close();
    }
  }, [open, initialFocus]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      aria-describedby={description ? descId : undefined}
      onClose={onClose}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        // A click on the backdrop (the dialog element itself, outside the panel) closes it.
        if (e.target === e.currentTarget) onClose();
      }}
      className="m-auto w-[min(32rem,calc(100vw-2rem))] rounded-lg border border-line bg-paper p-0 text-ink shadow-lg backdrop:bg-ink/40"
    >
      <div className="flex flex-col gap-5 p-6 sm:p-8">
        <div className="flex flex-col gap-2">
          <h2 id={titleId} className="text-h3 font-semibold">
            {title}
          </h2>
          {description ? (
            <div id={descId} className="text-body text-ink-soft">
              {description}
            </div>
          ) : null}
        </div>
        {children}
        {actions ? <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">{actions}</div> : null}
      </div>
    </dialog>
  );
}
