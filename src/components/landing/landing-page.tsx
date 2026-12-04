// The whole landing page. `live` reads the session for the calls to action and the header (the real
// page); without it everything is the signed-out version (the dev preview, no session read).
import { CandidateMotion } from "@/components/candidate/motion";
import { ButtonLink, type ButtonSize, type ButtonVariant } from "@/components/ui/button";
import { CLOSING, HERO, NAV } from "./copy";
import { ApplicantCta, SessionSlot, SignInCta, SignInLink } from "./cta";
import { HowItWorks } from "./how-it-works";
import { GlassIntro } from "./intro";
import { Closing, Hero, LandingFooter, PrivacyFairness, TeamSees } from "./sections";
import { LandingHeader } from "./site-header";
import { NO_JS, STATIC_LAYOUT } from "./static-css";

export function LandingPage({ live, intro = true }: { live: boolean; intro?: boolean }) {
  const Cta = live ? ApplicantCta : SignInCta;
  const cta = (label: string, size: ButtonSize = "lg", variant: ButtonVariant = "primary", className = "") => (
    <Cta label={label} size={size} variant={variant} className={className} />
  );
  const session = () => (live ? <SessionSlot /> : <SignInLink />);
  return (
    <CandidateMotion>
      <style>{`@media (prefers-reduced-motion: reduce){${STATIC_LAYOUT}}`}</style>
      <noscript>
        <style>{STATIC_LAYOUT + NO_JS}</style>
      </noscript>
      {intro ? <GlassIntro /> : null}
      <LandingHeader session={session()} cta={cta(NAV.cta, "md")} mobileSession={session()} mobileCta={cta(NAV.cta, "lg", "primary", "w-full")} />
      <main id="main" className="flex-1">
        <Hero
          primary={cta(HERO.primary, "lg", "primary", "max-sm:w-full")}
          secondary={
            <ButtonLink href="#how" variant="secondary" className="max-sm:w-full">
              {HERO.secondary}
            </ButtonLink>
          }
        />
        <HowItWorks />
        <TeamSees />
        <PrivacyFairness />
        <Closing cta={cta(CLOSING.primary, "lg", "inverse", "max-sm:w-full")} />
      </main>
      <LandingFooter />
    </CandidateMotion>
  );
}
