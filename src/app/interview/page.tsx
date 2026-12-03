import type { Metadata } from "next";
import { Suspense } from "react";
import { AccountPlaceholder, SiteHeader } from "@/components/candidate/chrome";
import { HeaderAccount } from "@/components/candidate/header-account";
import { CandidateMotion } from "@/components/candidate/motion";
import { RoomShell } from "@/components/candidate/room-shell";
import { InterviewRoom } from "./interview-room";

export const metadata: Metadata = { title: "Interview" };

export default function InterviewPage() {
  return (
    <RoomShell>
      <SiteHeader
        sticky={false}
        wide
        account={
          <Suspense fallback={<AccountPlaceholder />}>
            <HeaderAccount />
          </Suspense>
        }
      />
      <main id="main" className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <CandidateMotion>
          <InterviewRoom />
        </CandidateMotion>
      </main>
    </RoomShell>
  );
}
