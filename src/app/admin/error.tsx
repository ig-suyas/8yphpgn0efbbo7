"use client";
// Error state for every admin page. Shows no error details.
import { ErrorBlock } from "@/components/admin/states";

export default function AdminError({ retry }: { error: unknown; retry: () => void }) {
  return <ErrorBlock onRetry={retry} />;
}
