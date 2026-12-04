// Landing calls to action. The session decides the target, so the live version sits in <Suspense>
// behind a placeholder of the same size (nothing shifts when it streams in).
import { Suspense } from "react";
import { AccountMenu } from "@/components/admin/admin-header";
import { readSessionUser } from "@/components/candidate/header-account";
import { ButtonLink, buttonClass, type ButtonSize, type ButtonVariant } from "@/components/ui/button";
import { isAdmin } from "@/server/auth/admin";
import { ResumeOrStart } from "./cta-client";
import { NAV } from "./copy";

interface CtaProps {
  label: string;
  size?: ButtonSize;
  variant?: ButtonVariant;
  className?: string;
}

/** Signed out: the label, to /sign-in. Used directly by the dev preview (no session read). */
export function SignInCta({ label, size = "lg", variant = "primary", className = "" }: CtaProps) {
  return (
    <ButtonLink href="/sign-in" size={size} variant={variant} arrow className={className}>
      {label}
    </ButtonLink>
  );
}

function CtaPlaceholder({ label, size = "lg", variant = "primary", className = "" }: CtaProps) {
  // Same classes and label as the real button, invisible and inert: an exact footprint.
  return (
    <span aria-hidden className={`${buttonClass(variant, size, className)} invisible`}>
      {label}
      <span className="inline-block w-[18px]" />
    </span>
  );
}

async function LiveCta(props: CtaProps) {
  const user = await readSessionUser();
  return user ? (
    <ResumeOrStart label={props.label} size={props.size ?? "lg"} variant={props.variant ?? "primary"} className={props.className} />
  ) : (
    <SignInCta {...props} />
  );
}

export function ApplicantCta(props: CtaProps) {
  return (
    <Suspense fallback={<CtaPlaceholder {...props} />}>
      <LiveCta {...props} />
    </Suspense>
  );
}

const signInClass = "inline-flex min-h-11 items-center rounded-md px-3 text-small font-semibold text-ink transition-colors duration-150 ease-brand hover:bg-mist focus-ring";

export function SignInLink() {
  return (
    <a href="/sign-in" className={signInClass}>
      {NAV.signIn}
    </a>
  );
}

async function LiveSession() {
  const user = await readSessionUser();
  if (!user) return <SignInLink />;
  return (
    <AccountMenu
      user={{ name: user.name ?? null, email: user.email, image: user.image ?? null }}
      links={isAdmin(user) ? [{ href: "/admin", label: "Admin" }] : []}
    />
  );
}

/** Header session slot: "Sign in" or the account menu. */
export function SessionSlot() {
  return (
    <Suspense fallback={<span aria-hidden className="block h-11 w-[4.25rem]" />}>
      <LiveSession />
    </Suspense>
  );
}

