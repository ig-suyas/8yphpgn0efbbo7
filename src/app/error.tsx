"use client";
// Error state for candidate pages (admin pages have their own). Shows no error details.
import { SiteHeader } from "@/components/candidate/chrome";
import { ErrorState } from "@/components/candidate/states";

export default function CandidateError({ retry }: { error: unknown; retry: () => void }) {
  return (
    <>
      <title>Something went wrong · Workforce</title>
      <SiteHeader />
      <main id="main" className="flex flex-1 flex-col">
        <ErrorState onRetry={retry} />
      </main>
    </>
  );
}
