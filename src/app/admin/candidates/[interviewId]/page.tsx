import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { CandidateDetailView } from "@/components/admin/candidate-detail-view";
import { AdminActionsProvider } from "@/components/admin/detail-actions";
import { DetailSkeleton } from "@/components/admin/states";
import { productionAdminDeps } from "@/server/admin/deps";
import { DrizzleAdminRepo } from "@/server/admin/drizzle-repo";
import { requireAdminPage } from "@/server/admin/guard";
import { InterviewIdParam } from "@/server/admin/query";
import { viewCandidate } from "@/server/admin/service";

export const instant = false;
export const metadata: Metadata = { title: "Candidate" };

export default async function CandidateDetailPage({ params }: { params: Promise<{ interviewId: string }> }) {
  const admin = await requireAdminPage();
  const id = InterviewIdParam.safeParse((await params).interviewId);
  // Checked before streaming starts, so a missing interview is a real 404.
  if (!id.success || !(await new DrizzleAdminRepo().getInterview(id.data))) notFound();
  return (
    <Suspense fallback={<DetailSkeleton />}>
      <DetailLoader id={id.data} adminEmail={admin.email} />
    </Suspense>
  );
}

async function DetailLoader({ id, adminEmail }: { id: string; adminEmail: string }) {
  const detail = await viewCandidate(productionAdminDeps(), { email: adminEmail }, id);
  if (!detail) notFound();
  return (
    <AdminActionsProvider mode="live">
      <CandidateDetailView d={detail} />
    </AdminActionsProvider>
  );
}
