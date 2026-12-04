"use client";
// Interactive pieces of the candidate detail page: override form, scoring retry, export, delete
// dialogs, print. In "preview" mode (the dev preview with fixture data) nothing is sent anywhere.
import { Download, Printer, RotateCcw, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { createContext, use, useEffect, useId, useRef, useState, useTransition, type ReactNode } from "react";
import { formatPercent } from "@/lib/admin/format";
import { ArrowShift, focusRing, inputClass, primaryButton, quietButton, secondaryButton } from "./primitives";

type Mode = "live" | "preview";
const ModeContext = createContext<Mode>("live");

export function AdminActionsProvider({ mode, children }: { mode: Mode; children: ReactNode }) {
  return <ModeContext value={mode}>{children}</ModeContext>;
}

type Result<T> = { ok: true; data: T } | { ok: false; message: string };

async function send<T>(mode: Mode, method: string, url: string, body: unknown, fake: T): Promise<Result<T>> {
  if (mode === "preview") {
    await new Promise((r) => setTimeout(r, 400));
    return { ok: true, data: fake };
  }
  try {
    const res = await fetch(url, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      credentials: "same-origin",
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const title = typeof data?.title === "string" ? data.title : "That didn't work.";
      const detail = typeof data?.detail === "string" ? ` ${data.detail}` : "";
      return { ok: false, message: `${title}${detail}` };
    }
    return { ok: true, data: data as T };
  } catch {
    return { ok: false, message: "No connection. Please try again." };
  }
}

// ---------- Override ----------

export function OverrideForm({
  interviewId,
  questionId,
  criteria,
}: {
  interviewId: string;
  questionId: string;
  criteria: { criterion: string; score: number | null }[];
}) {
  const mode = use(ModeContext);
  const router = useRouter();
  const formId = useId();
  const [criterion, setCriterion] = useState(criteria[0]?.criterion ?? "");
  const current = criteria.find((c) => c.criterion === criterion)?.score ?? 0;
  const [score, setScore] = useState<number>(current);
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [pending, startTransition] = useTransition();
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (reason.trim().length < 3) {
      setMessage({ kind: "error", text: "Add a short reason so others know why." });
      return;
    }
    setBusy(true);
    setMessage(null);
    const r = await send<{ overall: { original: number | null; current: number | null } }>(
      mode,
      "POST",
      `/api/admin/interviews/${interviewId}/overrides`,
      { questionId, criterion, newScore: score, reason: reason.trim() },
      { overall: { original: 62.5, current: 66.1 } },
    );
    setBusy(false);
    if (!r.ok) {
      setMessage({ kind: "error", text: r.message });
      return;
    }
    setReason("");
    setMessage({ kind: "ok", text: `Saved. Overall is now ${formatPercent(r.data.overall.current)} (scorer: ${formatPercent(r.data.overall.original)}).` });
    if (mode === "live") startTransition(() => router.refresh());
  };

  return (
    <form
      className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_8rem]"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <label className="block">
        <span className="mb-1 block text-xs text-ink-soft">Criterion</span>
        <select
          className={inputClass}
          value={criterion}
          onChange={(e) => {
            setCriterion(e.target.value);
            setScore(criteria.find((c) => c.criterion === e.target.value)?.score ?? 0);
          }}
        >
          {criteria.map((c) => (
            <option key={c.criterion} value={c.criterion}>
              {c.criterion}
            </option>
          ))}
        </select>
      </label>
      <label className="block">
        <span className="mb-1 block text-xs text-ink-soft">New score (0–4)</span>
        <select className={`${inputClass} tnum`} value={score} onChange={(e) => setScore(Number(e.target.value))}>
          {[0, 1, 2, 3, 4].map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
      </label>
      <label className="block sm:col-span-2">
        <span className="mb-1 block text-xs text-ink-soft">Reason (required, kept with the override)</span>
        <textarea
          id={`${formId}-reason`}
          required
          minLength={3}
          maxLength={1000}
          rows={2}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          className={`${inputClass} min-h-20 py-2 leading-6`}
        />
      </label>
      <div className="flex flex-wrap items-center gap-4 sm:col-span-2">
        <button type="submit" className={primaryButton} disabled={busy || pending}>
          {busy ? "Saving…" : "Save override"} <ArrowShift />
        </button>
        <p role="status" aria-live="polite" className={`text-sm ${message?.kind === "error" ? "text-coral-ink" : "text-ink-soft"}`}>
          {message?.text ?? ""}
        </p>
      </div>
    </form>
  );
}

// ---------- Retry scoring ----------

export function RetryScoring({ interviewId, questionId }: { interviewId: string; questionId: string }) {
  const mode = use(ModeContext);
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [, startTransition] = useTransition();
  return (
    <div className="flex flex-wrap items-center gap-4">
      <button
        type="button"
        disabled={busy}
        className={secondaryButton}
        onClick={async () => {
          setBusy(true);
          setMessage("");
          const r = await send<{ status: string }>(mode, "POST", `/api/admin/interviews/${interviewId}/retry`, { questionId }, { status: "ok" });
          setBusy(false);
          if (!r.ok) return setMessage(r.message);
          setMessage(r.data.status === "ok" ? "Scored." : "Still pending. You can try again later.");
          if (mode === "live") startTransition(() => router.refresh());
        }}
      >
        <RotateCcw aria-hidden size={16} className={busy ? "animate-spin text-ink-soft [animation-direction:reverse]" : "text-ink-soft"} />
        {busy ? "Scoring…" : "Retry scoring"}
      </button>
      <p role="status" aria-live="polite" className="text-sm text-ink-soft">
        {message}
      </p>
    </div>
  );
}

// ---------- Export ----------

/** A plain download link: the API writes the audit row. Inert on the preview page. */
export function ExportCandidate({ userId }: { userId: string }) {
  const mode = use(ModeContext);
  return (
    <a href={mode === "live" ? `/api/admin/candidates/${userId}/export` : "#"} download className={`${quietButton} no-print`}>
      <Download aria-hidden size={16} />
      Export all candidate data (JSON)
    </a>
  );
}

// ---------- Delete ----------

type DeleteProps = { email: string; afterHref: string };

/** This interview only (and the account, when nothing else uses it). */
export function DeleteInterview({ interviewId, ...props }: DeleteProps & { interviewId: string }) {
  return (
    <ConfirmDelete
      {...props}
      url={`/api/admin/interviews/${interviewId}`}
      label="Delete this interview"
      heading="Delete this interview?"
      explanation="This permanently removes the interview, transcript, scores and overrides, and the account if nothing else uses it. It cannot be undone. The audit log keeps only the interview id."
    />
  );
}

/** Everything stored about the person: every interview, the profile and the account. */
export function DeleteCandidateData({ userId, ...props }: DeleteProps & { userId: string }) {
  return (
    <ConfirmDelete
      {...props}
      url={`/api/admin/candidates/${userId}`}
      label="Delete all candidate data"
      heading="Delete all of this candidate’s data?"
      explanation="This permanently removes every interview of this person, with answers, integrity signals, scores, overrides, profile and the account. It cannot be undone. The audit log keeps only ids. Export first if you need a copy."
    />
  );
}

function ConfirmDelete({ url, email, afterHref, label, heading, explanation }: DeleteProps & { url: string; label: string; heading: string; explanation: string }) {
  const mode = use(ModeContext);
  const router = useRouter();
  const ref = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const matches = typed.trim().toLowerCase() === email.toLowerCase();

  const close = () => {
    ref.current?.close();
    setTyped("");
    setError("");
  };

  return (
    <>
      <button
        type="button"
        className={`${quietButton} no-print text-coral-ink hover:bg-coral-wash hover:text-coral-ink`}
        onClick={() => {
          ref.current?.showModal();
          inputRef.current?.focus();
        }}
      >
        <Trash2 aria-hidden size={16} />
        {label}
      </button>
      <dialog
        ref={ref}
        aria-labelledby={titleId}
        onClose={() => {
          setTyped("");
          setError("");
        }}
        onClick={(e) => {
          if (e.target === ref.current) close();
        }}
        className="no-print m-auto w-[min(92vw,28rem)] rounded-xl border border-line bg-white p-0 text-ink shadow-lg backdrop:bg-ink/30"
      >
        <form
          method="dialog"
          className="space-y-4 p-6"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!matches) return;
            setBusy(true);
            setError("");
            const r = await send(mode, "DELETE", url, { confirmEmail: typed.trim() }, {});
            setBusy(false);
            if (!r.ok) return setError(r.message);
            close();
            if (mode === "live") router.replace(afterHref);
          }}
        >
          <h2 id={titleId} className="font-display text-xl font-medium">
            {heading}
          </h2>
          <p className="text-sm leading-6 text-ink-soft">{explanation}</p>
          <label className="block">
            <span className="mb-1 block text-sm text-ink">
              Type <span className="font-medium">{email}</span> to confirm
            </span>
            <input
              ref={inputRef}
              type="email"
              autoComplete="off"
              spellCheck={false}
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              className={inputClass}
            />
          </label>
          {error ? (
            <p role="alert" className="text-sm text-coral-ink">
              {error}
            </p>
          ) : null}
          <div className="flex flex-wrap justify-end gap-3 pt-2">
            <button type="button" className={secondaryButton} onClick={close}>
              Keep it
            </button>
            <button
              type="submit"
              disabled={!matches || busy}
              className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-pill bg-coral-ink px-5 text-sm font-medium text-white transition-opacity duration-150 ease-brand hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40 ${focusRing}`}
            >
              {busy ? "Deleting…" : "Delete permanently"}
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}

// ---------- Print ----------

/** Opens every <details> before printing so collapsed sections are in the PDF. */
export function PrintButton() {
  useEffect(() => {
    const opened: HTMLDetailsElement[] = [];
    const before = () => {
      document.querySelectorAll("details:not([open])").forEach((d) => {
        (d as HTMLDetailsElement).open = true;
        opened.push(d as HTMLDetailsElement);
      });
    };
    const after = () => {
      opened.splice(0).forEach((d) => (d.open = false));
    };
    window.addEventListener("beforeprint", before);
    window.addEventListener("afterprint", after);
    return () => {
      window.removeEventListener("beforeprint", before);
      window.removeEventListener("afterprint", after);
    };
  }, []);
  return (
    <button type="button" className={`${secondaryButton} no-print`} onClick={() => window.print()}>
      <Printer aria-hidden size={16} className="text-ink-soft" />
      Print or save PDF
    </button>
  );
}
