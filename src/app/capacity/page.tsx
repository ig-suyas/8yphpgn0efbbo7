// Shown when today's usage budget is used up and no new interview can start.
import type { Metadata } from "next";
import Link from "next/link";
import { Arrow, SiteFooter, SiteHeader, primaryCta } from "@/components/candidate/chrome";
import { PageState } from "@/components/candidate/states";

export const metadata: Metadata = { title: "At capacity today" };

export default function CapacityPage() {
  return (
    <>
      <SiteHeader />
      <main id="main" className="flex flex-1 flex-col page-fade">
        <PageState
          kind="error"
          eyebrow="Busy today"
          title="We are at capacity today."
          body="Please try again tomorrow. Interviews already under way carry on as normal."
          actions={
            <Link href="/" className={primaryCta}>
              Go to the home page
              <Arrow />
            </Link>
          }
        />
      </main>
      <SiteFooter />
    </>
  );
}
