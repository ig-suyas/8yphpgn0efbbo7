import { Suspense } from "react";
import type { Metadata } from "next";
import { Card, CalmNotice, Shell, Wordmark, buttonClass } from "@/components/ui";
import { continueWithGoogle } from "./actions";
import { SignInMessage } from "./sign-in-message";

export const metadata: Metadata = { title: "Sign in · Workforce" };

export default function SignInPage() {
  return (
    <Shell>
      <Wordmark />
      <Card>
        <h1 className="text-2xl font-medium text-ink">AI screening interview</h1>
        <p className="mt-3 text-base text-ink/80">
          A short text interview with an AI interviewer. There is no timer. Answer in your own words.
        </p>

        <div className="mt-6">
          <CalmNotice>
            This is a demo. Your name, Google email and answers are stored so the team can review them.
          </CalmNotice>
        </div>

        <Suspense fallback={null}>
          <SignInMessage />
        </Suspense>

        <form action={continueWithGoogle} className="mt-6">
          <button type="submit" className={buttonClass}>
            Continue with Google
          </button>
          <p className="mt-3 text-xs text-stone">
            By continuing you agree to the demo notice above. We ask Google only for your name, email and picture.
          </p>
        </form>
      </Card>
    </Shell>
  );
}
