"use client";
// Last-resort error page (replaces the root layout). Shows no error details.
import "./globals.css";
import { ErrorState } from "@/components/candidate/states";

export default function GlobalError({ retry }: { error: unknown; retry: () => void }) {
  return (
    <html lang="en">
      <body className="flex min-h-screen flex-col bg-paper text-ink">
        <title>Something went wrong · Workforce</title>
        <main id="main" className="flex flex-1 flex-col">
          <ErrorState onRetry={retry} />
        </main>
      </body>
    </html>
  );
}
