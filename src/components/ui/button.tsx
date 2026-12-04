// Buttons: one system, three variants (primary, secondary, quiet) and two sizes. "inverse" is the
// primary button on an ink surface. The arrow moves a few
// pixels right on hover and on keyboard focus (transform only; still under reduced motion).
// Server-safe: no hooks. Use <Button> for actions and <ButtonLink> for navigation.
import Link from "next/link";
import type { ButtonHTMLAttributes, ComponentProps, ReactNode } from "react";

export type ButtonVariant = "primary" | "secondary" | "quiet" | "inverse";
export type ButtonSize = "md" | "lg";

const base =
  "group inline-flex shrink-0 items-center justify-center gap-2.5 whitespace-nowrap rounded-md font-semibold transition-[background-color,border-color,color] duration-150 ease-brand focus-ring disabled:pointer-events-none disabled:opacity-45";

const variants: Record<ButtonVariant, string> = {
  primary: "bg-ink text-paper hover:bg-[#2b2b27] active:bg-black",
  secondary: "border border-line-strong bg-transparent text-ink hover:border-ink hover:bg-paper-raised",
  inverse: "bg-paper text-ink hover:bg-white",
  quiet: "text-ink underline decoration-line-strong decoration-1 underline-offset-[6px] hover:decoration-ink",
};

const sizes: Record<ButtonSize, string> = { md: "min-h-11 text-small", lg: "min-h-12 text-body" };
const pads: Record<ButtonSize, string> = { md: "px-4", lg: "px-5" };

/** Class names for anything that should look like a button (links, summary elements, labels). */
export function buttonClass(variant: ButtonVariant = "primary", size: ButtonSize = "lg", extra = ""): string {
  return `${base} ${variants[variant]} ${sizes[size]} ${variant === "quiet" ? "px-1" : pads[size]} ${extra}`.trim();
}

/** The arrow that shifts right on hover and focus. Accent on primary, ink elsewhere. */
export function ButtonArrow({ variant = "primary" }: { variant?: ButtonVariant }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 20 20"
      width="18"
      height="18"
      className={`shrink-0 transition-transform duration-200 ease-brand group-hover:translate-x-1 group-focus-visible:translate-x-1 motion-reduce:transform-none ${
        variant === "primary" ? "text-accent" : "text-ink"
      }`}
    >
      <path d="M3.5 10h12m-4.5-4.5L15.5 10 11 14.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

interface Common {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Show the shifting arrow after the label. */
  arrow?: boolean;
  children: ReactNode;
}

export function Button({ variant = "primary", size = "lg", arrow = false, className = "", children, type = "button", ...rest }: Common & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type={type} className={buttonClass(variant, size, className)} {...rest}>
      {children}
      {arrow ? <ButtonArrow variant={variant} /> : null}
    </button>
  );
}

export function ButtonLink({ variant = "primary", size = "lg", arrow = false, className = "", children, ...rest }: Common & ComponentProps<typeof Link>) {
  return (
    <Link className={buttonClass(variant, size, className)} {...rest}>
      {children}
      {arrow ? <ButtonArrow variant={variant} /> : null}
    </Link>
  );
}
