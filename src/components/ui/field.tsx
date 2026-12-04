// A labelled form field: label, optional hint, the control, optional error. The control gets its id
// and aria-describedby from here so every input is labelled the same way.
import { cloneElement, isValidElement, type ReactElement, type ReactNode } from "react";

interface FieldProps {
  id: string;
  label: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  /** One input, textarea or select. */
  children: ReactElement<{ id?: string; "aria-describedby"?: string; invalid?: boolean }>;
  className?: string;
}

export function Field({ id, label, hint, error, children, className = "" }: FieldProps) {
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(" ") || undefined;
  const control = isValidElement(children) ? cloneElement(children, { id, "aria-describedby": describedBy, invalid: Boolean(error) || undefined }) : children;
  return (
    <div className={`flex flex-col gap-2 ${className}`}>
      <label htmlFor={id} className="text-small font-semibold text-ink">
        {label}
      </label>
      {hint ? (
        <p id={hintId} className="-mt-1 text-caption text-ink-soft">
          {hint}
        </p>
      ) : null}
      {control}
      {error ? (
        <p id={errorId} className="text-caption font-semibold text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
