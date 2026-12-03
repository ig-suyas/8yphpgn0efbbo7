// DEV ONLY: renders the admin UI components with fixture data for visual QA (no auth bypass:
// nothing here reads the database or the session). Returns 404 in production.
import { notFound } from "next/navigation";
import { AdminHeader } from "@/components/admin/admin-header";
import { CandidateDetailView } from "@/components/admin/candidate-detail-view";
import { CandidatesView } from "@/components/admin/candidates-view";
import { AdminActionsProvider } from "@/components/admin/detail-actions";
import { FIXTURE_ADMIN, FIXTURE_NOW, fixtureDetail, fixtureList, fixtureOverview } from "@/components/admin/fixtures";
import { AdminMotion } from "@/components/admin/motion";
import { OverviewView } from "@/components/admin/overview-view";
import { SectionHeading } from "@/components/admin/primitives";
import { DetailSkeleton, EmptyInterviews, ErrorBlock, NoResults, NotFoundBlock, OverviewSkeleton, TableSkeleton } from "@/components/admin/states";
import { parseListQuery } from "@/server/admin/query";

export const instant = false;

const BASE = "/dev/admin-preview";
const LINKS = [
  { href: `${BASE}?view=overview`, label: "Overview" },
  { href: `${BASE}?view=candidates`, label: "Candidates" },
];

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function AdminPreviewPage({ searchParams }: { searchParams: SearchParams }) {
  if (process.env.NODE_ENV === "production") notFound();
  const sp = await searchParams;
  const view = typeof sp.view === "string" ? sp.view : "overview";
  const active = view === "overview" || view === "empty" ? LINKS[0].href : LINKS[1].href;

  return (
    <AdminMotion>
      <AdminHeader user={FIXTURE_ADMIN} links={LINKS} activeHref={active} preview />
      <main id="main" className="mx-auto w-full max-w-[1200px] flex-1 px-4 pb-24 pt-10 sm:px-6 lg:px-10 lg:pt-14">
        {view === "candidates" ? (
          <CandidatesView
            data={fixtureList(parseListQuery(sp))}
            now={FIXTURE_NOW}
            basePath={`${BASE}?view=candidates`}
            detailBase={`${BASE}?view=detail&id=`}
            exportPath={`${BASE}?view=candidates`}
          />
        ) : view === "detail" ? (
          <AdminActionsProvider mode="preview">
            <CandidateDetailView d={fixtureDetail()} backHref={`${BASE}?view=candidates`} />
          </AdminActionsProvider>
        ) : view === "states" ? (
          <div className="space-y-16">
            <section className="space-y-4">
              <SectionHeading title="Loading: overview" />
              <OverviewSkeleton />
            </section>
            <section className="space-y-4">
              <SectionHeading title="Loading: candidates" />
              <TableSkeleton rows={4} />
            </section>
            <section className="space-y-4">
              <SectionHeading title="Loading: detail" />
              <DetailSkeleton />
            </section>
            <section className="space-y-4">
              <SectionHeading title="Empty" />
              <EmptyInterviews />
            </section>
            <section className="space-y-4">
              <SectionHeading title="No results" />
              <NoResults clearHref={`${BASE}?view=candidates`} />
            </section>
            <section className="space-y-4">
              <SectionHeading title="Error" />
              <ErrorBlock />
            </section>
            <section className="space-y-4">
              <SectionHeading title="No permission (the same 404 as any missing page)" />
              <NotFoundBlock />
            </section>
          </div>
        ) : (
          <OverviewView
            data={fixtureOverview(view === "empty")}
            basePath={`${BASE}?view=overview`}
            candidatesHref={`${BASE}?view=candidates`}
            detailBase={`${BASE}?view=detail&id=`}
          />
        )}
      </main>
    </AdminMotion>
  );
}
