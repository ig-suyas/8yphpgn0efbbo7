import { Suspense } from "react";
import { AccountPlaceholder, SiteFooter, SiteHeader } from "@/components/candidate/chrome";
import { HeaderAccount } from "@/components/candidate/header-account";
import { LandingView } from "@/components/candidate/landing";
import { CtaPlaceholder, LandingCta } from "@/components/candidate/landing-cta";
import { CandidateMotion } from "@/components/candidate/motion";

// Public landing page (the proxy lets signed-out visitors see it).
export default function Home() {
  return (
    <CandidateMotion>
      <SiteHeader
        account={
          <Suspense fallback={<AccountPlaceholder />}>
            <HeaderAccount />
          </Suspense>
        }
      />
      <main id="main" className="flex-1">
        <LandingView
          cta={
            <Suspense fallback={<CtaPlaceholder />}>
              <LandingCta />
            </Suspense>
          }
        />
      </main>
      <SiteFooter />
    </CandidateMotion>
  );
}
