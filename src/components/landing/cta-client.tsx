"use client";
// Signed-in call to action: "Resume interview" when one is under way, otherwise the normal label to /start.
import { useEffect, useState } from "react";
import { api, type CandidateTurn } from "@/components/api";
import { ButtonLink, type ButtonSize, type ButtonVariant } from "@/components/ui/button";

/** One lookup per page load, shared by every call to action on the page. */
let inProgress: Promise<boolean> | null = null;
const hasInterviewInProgress = () =>
  (inProgress ??= api<{ interview: CandidateTurn | null }>("/api/interviews/current").then(
    (r) => r.ok && r.data.interview?.status === "in_progress",
  ));

export function ResumeOrStart({ label, size, variant, className }: { label: string; size: ButtonSize; variant: ButtonVariant; className?: string }) {
  const [resume, setResume] = useState(false);
  useEffect(() => {
    let cancelled = false;
    void hasInterviewInProgress().then((yes) => {
      if (!cancelled && yes) setResume(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  return (
    <ButtonLink href={resume ? "/interview" : "/start"} size={size} variant={variant} arrow className={className}>
      {resume ? "Resume interview" : label}
    </ButtonLink>
  );
}
