import type { Metadata } from "next";
import { Suspense } from "react";
import { CandidatesView } from "@/components/admin/candidates-view";
import { TableSkeleton } from "@/components/admin/states";
import type { ListQuery } from "@/lib/admin/types";
import { productionAdminDeps } from "@/server/admin/deps";
import { requireAdminPage } from "@/server/admin/guard";
import { listQueryToParams, parseListQuery } from "@/server/admin/query";
import { listCandidates } from "@/server/admin/service";

export const instant = false;
export const metadata: Metadata = { title: "Candidates" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function AdminCandidatesPage({ searchParams }: { searchParams: SearchParams }) {
  await requireAdminPage();
  const query = parseListQuery(await searchParams);
  return (
    <Suspense key={listQueryToParams(query).toString()} fallback={<TableSkeleton />}>
      <CandidatesLoader query={query} />
    </Suspense>
  );
}

async function CandidatesLoader({ query }: { query: ListQuery }) {
  const data = await listCandidates(productionAdminDeps(), query);
  return <CandidatesView data={data} now={new Date().toISOString()} />;
}
