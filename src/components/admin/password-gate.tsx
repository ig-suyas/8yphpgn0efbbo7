"use client";
// The admin password page: one field, one button, nothing else. Shown by the proxy in place of any admin
// page when there is no admin session, so the address stays the requested page and a reload continues to
// it once the cookie is set. The attempt is never stored or logged in the browser.
import { useRef, useState } from "react";
import { ArrowShift, inputClass, primaryButton } from "./primitives";

type Status = { kind: "idle" } | { kind: "sending" } | { kind: "wrong" } | { kind: "locked"; minutes: number } | { kind: "trouble" };

export function PasswordGate() {
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const inputRef = useRef<HTMLInputElement>(null);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const field = inputRef.current;
    if (!field?.value || status.kind === "sending") return;
    setStatus({ kind: "sending" });
    const res = await fetch("/api/admin-session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: field.value }),
      credentials: "same-origin",
    }).catch(() => null);
    field.value = "";
    if (res?.ok) {
      window.location.reload();
      return;
    }
    if (res?.status === 429) {
      const sec = Number(res.headers.get("Retry-After")) || 900;
      setStatus({ kind: "locked", minutes: Math.max(1, Math.ceil(sec / 60)) });
    } else if (res?.status === 401) setStatus({ kind: "wrong" });
    else setStatus({ kind: "trouble" });
    field.focus();
  }

  const message =
    status.kind === "wrong"
      ? "That password did not work."
      : status.kind === "locked"
        ? `Too many attempts. Please try again in about ${status.minutes} minute${status.minutes === 1 ? "" : "s"}.`
        : status.kind === "trouble"
          ? "Something went wrong. Please try again."
          : "";

  return (
    <main id="main" className="flex min-h-dvh flex-1 items-center justify-center px-6 py-16">
      <div className="w-full max-w-sm">
        <p className="flex items-baseline gap-2">
          <span className="font-display text-xl font-medium tracking-tight text-ink">Workforce</span>
          <span className="text-xs font-medium uppercase tracking-[0.14em] text-ink-soft">Review</span>
        </p>
        <h1 className="mt-8 font-display text-3xl font-medium tracking-tight text-ink">Admin</h1>
        <form onSubmit={submit} className="mt-6 flex flex-col gap-4" noValidate>
          <div className="flex flex-col gap-2">
            <label htmlFor="admin-password" className="text-sm font-medium text-ink">
              Password
            </label>
            <input
              ref={inputRef}
              id="admin-password"
              name="password"
              type="password"
              autoComplete="current-password"
              required
              autoFocus
              maxLength={200}
              aria-describedby="admin-password-status"
              className={`${inputClass} text-base`}
            />
          </div>
          <p id="admin-password-status" role="status" aria-live="polite" className="min-h-5 text-sm text-ink-soft">
            {message}
          </p>
          <button type="submit" disabled={status.kind === "sending"} className={primaryButton}>
            Continue
            <ArrowShift />
          </button>
        </form>
      </div>
    </main>
  );
}
