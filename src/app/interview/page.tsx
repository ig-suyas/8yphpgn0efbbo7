import type { Metadata } from "next";
import { Shell, Wordmark } from "@/components/ui";
import { InterviewRoom } from "./interview-room";

export const metadata: Metadata = { title: "Interview · Workforce" };

export default function InterviewPage() {
  return (
    <Shell>
      <Wordmark />
      <InterviewRoom />
    </Shell>
  );
}
