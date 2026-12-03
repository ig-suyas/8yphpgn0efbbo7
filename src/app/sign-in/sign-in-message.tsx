"use client";

import { useSearchParams } from "next/navigation";

/** Shows a calm note when Auth.js sends the user back with ?error=... */
export function SignInMessage() {
  const error = useSearchParams().get("error");
  if (!error) return null;
  return (
    <p role="status" className="mt-4 text-sm text-ink/80">
      Sign-in didn&apos;t complete. Please try again with a Google account that has a verified email.
    </p>
  );
}
