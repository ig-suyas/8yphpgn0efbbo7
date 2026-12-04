"use client";

import { useSearchParams } from "next/navigation";

/** Shows a calm note when Auth.js sends the user back with ?error=... */
export function SignInMessage() {
  const error = useSearchParams().get("error");
  if (!error) return null;
  return (
    <p role="status" className="mt-4 text-base text-ink-soft">
      {error === "rate_limited"
        ? "There have been many sign-in attempts from this network. Please wait a few minutes and try again."
        : "Sign-in didn't complete. Please try again with a Google account that has a verified email."}
    </p>
  );
}
