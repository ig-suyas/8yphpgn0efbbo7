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
        <p className="mt-2 text-sm text-ink/70">
          A short conversation with an AI interviewer, in one sitting. If you refresh the page, you&apos;ll pick up where you left off.
        </p>
        <p className="mt-3 rounded-md bg-sage px-4 py-3 text-xs text-ink">
          This is a demo. To keep this fair, the page records when it loses focus and when text is pasted. Only the review team sees this.
        </p>
        <StartForm tracks={tracks} />
      </Card>
    </Shell>
  );
}
