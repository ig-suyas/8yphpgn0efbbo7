// DEV ONLY: renders the candidate UI components with fixture data for visual QA (no auth bypass:
// nothing here reads the database or the session, and nothing calls an API). Returns 404 in production.
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AccountMenu } from "@/components/admin/admin-header";
import { secondaryCta, SiteFooter, SiteHeader, SignInLink } from "@/components/candidate/chrome";
import { EndScreen } from "@/components/candidate/end-screen";
import { FIXTURE_CANDIDATE, FIXTURE_DRAFT, FIXTURE_FOLLOW_UP, FIXTURE_INTRO, FIXTURE_QUESTION } from "@/components/candidate/fixtures";
import { LandingView } from "@/components/candidate/landing";
import { SignInCta } from "@/components/candidate/landing-cta";
import { CandidateMotion } from "@/components/candidate/motion";
import { RoomPreview, StartPreview } from "@/components/candidate/preview-client";
import { RoomShell } from "@/components/candidate/room-shell";
import { SignInView } from "@/components/candidate/sign-in-view";
import { ErrorState, NotFoundState } from "@/components/candidate/states";
import { startTracks } from "@/app/start/tracks";

export const instant = false;
export const metadata: Metadata = { title: "Candidate preview" };

const VIEWS = ["landing", "signin", "start", "resume", "intro", "room", "followup", "thinking", "retry", "trouble", "loading", "ended", "done", "notfound", "error"] as const;
type View = (typeof VIEWS)[number];
type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const account = <AccountMenu user={FIXTURE_CANDIDATE} links={[{ href: "/dev/candidate-preview?view=landing", label: "Admin" }]} preview />;

function Page({ children, signedIn = true, footer = true, signInLink = true }: { children: React.ReactNode; signedIn?: boolean; footer?: boolean; signInLink?: boolean }) {
  return (
    <>
      <SiteHeader account={signedIn ? account : signInLink ? <SignInLink /> : undefined} />
      <main id="main" className="flex flex-1 flex-col">
        {children}
      </main>
      {footer ? <SiteFooter /> : null}
    </>
  );
}

function Room({ children }: { children: React.ReactNode }) {
  return (
    <RoomShell>
      <SiteHeader sticky={false} wide account={account} />
      <main id="main" className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        {children}
      </main>
    </RoomShell>
  );
}

export default async function CandidatePreviewPage({ searchParams }: { searchParams: SearchParams }) {
  if (process.env.NODE_ENV === "production") notFound();
  const sp = await searchParams;
  const view: View = VIEWS.includes(sp.view as View) ? (sp.view as View) : "landing";

  let body: React.ReactNode;
  switch (view) {
    case "landing":
      body = (
        <Page signedIn={false}>
          <LandingView cta={<SignInCta />} />
        </Page>
      );
      break;
    case "signin":
      body = (
        <Page signedIn={false} signInLink={false}>
          <SignInView />
        </Page>
      );
      break;
    case "start":
    case "resume":
      body = (
        <Page>
          <StartPreview tracks={startTracks()} active={view === "resume"} />
        </Page>
      );
      break;
    case "intro":
      body = <Room><RoomPreview turn={FIXTURE_INTRO} /></Room>;
      break;
    case "room":
      body = <Room><RoomPreview turn={FIXTURE_QUESTION} text={FIXTURE_DRAFT} /></Room>;
      break;
    case "followup":
      body = <Room><RoomPreview turn={FIXTURE_FOLLOW_UP} /></Room>;
      break;
    case "thinking":
      body = <Room><RoomPreview turn={FIXTURE_QUESTION} phase="sending" frozen /></Room>;
      break;
    case "retry":
      body = <Room><RoomPreview turn={FIXTURE_QUESTION} phase="sending" notice="retrying" frozen /></Room>;
      break;
    case "trouble":
      body = <Room><RoomPreview turn={FIXTURE_QUESTION} notice="failed" text={FIXTURE_DRAFT} /></Room>;
      break;
    case "loading":
      body = <Room><RoomPreview turn={{ ...FIXTURE_QUESTION, message: "" }} phase="loading" frozen /></Room>;
      break;
    case "ended":
      body = <Room><EndScreen kind="ended" /></Room>;
      break;
    case "done":
      body = (
        <Page footer={false}>
          <EndScreen kind="done" actions={<button type="button" className={secondaryCta}>Sign out</button>} />
        </Page>
      );
      break;
    case "notfound":
      body = <Page signedIn={false}><NotFoundState /></Page>;
      break;
    case "error":
      body = <Page signedIn={false}><ErrorState /></Page>;
      break;
  }
  return <CandidateMotion>{body}</CandidateMotion>;
}
