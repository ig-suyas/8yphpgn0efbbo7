// Text inputs: 48px tall, 8px radius, a 3:1 border, the shared focus ring. Invalid state uses the
// danger colour on the border only (candidate pages never pass `invalid`: no red for applicants).
import type { InputHTMLAttributes, TextareaHTMLAttributes } from "react";

const control =
  "w-full rounded-md border bg-paper-raised px-3.5 text-body text-ink placeholder:text-ink-soft/80 transition-colors duration-150 ease-brand focus-ring disabled:cursor-not-allowed disabled:opacity-60";

const tone = (invalid?: boolean) => (invalid ? "border-danger" : "border-line-strong hover:border-ink/60");

export function Input({ invalid, className = "", ...rest }: InputHTMLAttributes<HTMLInputElement> & { invalid?: boolean }) {
  return <input aria-invalid={invalid || undefined} className={`${control} ${tone(invalid)} min-h-12 ${className}`} {...rest} />;
}

export function Textarea({ invalid, className = "", ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement> & { invalid?: boolean }) {
  return <textarea aria-invalid={invalid || undefined} className={`${control} ${tone(invalid)} min-h-32 py-3 leading-relaxed ${className}`} {...rest} />;
}
