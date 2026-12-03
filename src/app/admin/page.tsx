import type { Metadata } from "next";
import { Suspense } from "react";
import { OverviewView } from "@/components/admin/overview-view";
import { OverviewSkeleton } from "@/components/admin/states";
import { productionAdminDeps } from "@/server/admin/deps";
import { requireAdminPage } from "@/server/admin/guard";
import { parseOverviewQuery } from "@/server/admin/query";
import { getOverview } from "@/server/admin/service";
import type { RangeKey } from "@/lib/admin/types";

export const instant = false;
export const metadata: Metadata = { title: "Overview" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function AdminOverviewPage({ searchParams }: { searchParams: SearchParams }) {
  await requireAdminPage();
  const { range, includeSample } = parseOverviewQuery(await searchParams);
  return (
    <Suspense key={`${range}:${includeSample}`} fallback={<OverviewSkeleton />}>
      <OverviewLoader range={range} includeSample={includeSample} />
    </Suspense>
  );
}

async function OverviewLoader({ range, includeSample }: { range: RangeKey; includeSample: boolean }) {
  const data = await getOverview(productionAdminDeps(), range, includeSample);
  return <OverviewView data={data} />;
}
