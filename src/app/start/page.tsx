import type { Metadata } from "next";
import { Suspense } from "react";
import { AccountPlaceholder, SiteFooter, SiteHeader } from "@/components/candidate/chrome";
import { HeaderAccount } from "@/components/candidate/header-account";
import { StartForm } from "./start-form";
import { startTracks } from "./tracks";

export const metadata: Metadata = { title: "Choose your interview" };

export default function StartPage() {
  return (
    <>
      <SiteHeader
        account={
          <Suspense fallback={<AccountPlaceholder />}>
            <HeaderAccount />
          </Suspense>
        }
      />
      <main id="main" className="flex-1 page-fade">
        <StartForm tracks={startTracks()} />
      </main>
      <SiteFooter />
    </>
  );
}
