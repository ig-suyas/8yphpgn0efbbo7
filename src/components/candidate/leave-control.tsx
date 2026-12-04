"use client";
// One quiet "Leave" control, like a real call, with a confirm step. Leaving ends the interview (it is
// marked abandoned and cannot be resumed), so the safe choice ("Stay") is the primary button and has
// focus. Never red. Presentational: the caller does the request and reports whether it worked.
import { LogOut } from "lucide-react";
import { useRef, useState } from "react";
import { primaryCta, quietButton, secondaryCta } from "./chrome";

export function LeaveControl({ onLeave }: { onLeave: () => Promise<boolean> }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [leaving, setLeaving] = useState(false);
  const [failed, setFailed] = useState(false);

  const open = () => {
    setFailed(false);
    const d = dialog.current;
    if (!d) return;
    if (typeof d.showModal === "function") d.showModal();
    else d.setAttribute("open", "");
  };
  const close = () => {
    const d = dialog.current;
    if (!d) return;
    if (typeof d.close === "function") d.close();
    else d.removeAttribute("open");
  };
  const leave = async () => {
    setLeaving(true);
    setFailed(false);
    const ok = await onLeave();
    setLeaving(false);
    if (!ok) setFailed(true);
  };

  return (
    <>
      <button type="button" onClick={open} className={quietButton} data-leave>
        <LogOut aria-hidden size={16} strokeWidth={2} />
        Leave
      </button>
      <dialog
        ref={dialog}
        aria-labelledby="leave-title"
        aria-describedby="leave-body"
        className="m-auto w-[min(26rem,calc(100vw-2rem))] rounded-xl border border-line bg-paper p-6 text-ink shadow-lg backdrop:bg-ink/30"
      >
        <h2 id="leave-title" className="font-display text-xl">
          Leave the interview?
        </h2>
        <p id="leave-body" className="mt-2 text-sm leading-relaxed text-ink-soft">
          If you leave now, this interview ends and can&apos;t be picked up again.
        </p>
        {failed ? (
          <p role="status" className="mt-3 rounded-md bg-sage px-3 py-2 text-sm text-sage-ink">
            That didn&apos;t go through. Please try again in a moment.
          </p>
        ) : null}
        <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button type="button" onClick={() => void leave()} disabled={leaving} className={secondaryCta}>
            {leaving ? "Leaving…" : "Leave"}
          </button>
          <button type="button" autoFocus onClick={close} className={primaryCta}>
            Stay
          </button>
        </div>
      </dialog>
    </>
  );
}
