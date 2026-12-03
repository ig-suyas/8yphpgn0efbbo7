import type { Metadata } from "next";
import { listTracks } from "@/ai-screening";
import { Card, Shell, Wordmark } from "@/components/ui";
import { StartForm } from "./start-form";

export const metadata: Metadata = { title: "Start · Workforce" };

export default function StartPage() {
  // Only enabled tracks: DSA is disabled in the bank and is not selectable.
  const tracks = listTracks().map((t) => ({ id: t.id, title: t.title, description: t.description }));
  return (
    <Shell>
      <Wordmark />
      <Card>
        <h1 className="text-2xl font-medium text-ink">Choose your interview</h1>
        <p className="mt-2 text-sm text-ink/70">Three questions, no timer. You can pause and come back.</p>
        <StartForm tracks={tracks} />
      </Card>
    </Shell>
  );
}
