// Landing call to action. Reads the session, so it sits inside <Suspense>.
// Signed out: "Sign in to begin". Signed in: "Start interview" or "Resume interview" (from GET /api/interviews/current).
import Link from "next/link";
import { Arrow, primaryCta } from "./chrome";
import { readSessionUser } from "./header-account";
import { ResumeOrStart } from "./landing-client";

export function SignInCta() {
  return (
    <Link href="/sign-in" className={`${primaryCta} min-w-[15.5rem]`}>
      Sign in to begin
      <Arrow />
    </Link>
  );
}

/** Same footprint as the button, so nothing shifts when the real one streams in. */
export function CtaPlaceholder() {
  return <span aria-hidden className="inline-flex min-h-12 min-w-[15.5rem] rounded-pill bg-ink/85" />;
}

export async function LandingCta() {
  const user = await readSessionUser();
  return user ? <ResumeOrStart /> : <SignInCta />;
}
