import { Suspense } from "react";
import type { Metadata } from "next";
import { SiteFooter, SiteHeader } from "@/components/candidate/chrome";
import { SignInView } from "@/components/candidate/sign-in-view";
import { continueWithGoogle } from "./actions";
import { SignInMessage } from "./sign-in-message";

export const metadata: Metadata = { title: "Sign in" };

export default function SignInPage() {
  return (
    <>
      <SiteHeader />
      <main id="main" className="flex flex-1 flex-col page-fade">
        <SignInView
          action={continueWithGoogle}
          message={
            <Suspense fallback={null}>
              <SignInMessage />
            </Suspense>
          }
        />
      </main>
      <SiteFooter />
    </>
  );
}
