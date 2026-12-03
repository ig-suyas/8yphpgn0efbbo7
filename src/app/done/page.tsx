import type { Metadata } from "next";
import { SiteHeader } from "@/components/candidate/chrome";
import { secondaryCta } from "@/components/candidate/chrome";
import { EndScreen } from "@/components/candidate/end-screen";
import { signOutAction } from "../sign-in/actions";

export const metadata: Metadata = { title: "Thank you" };

// End screen: no result and no score.
export default function DonePage() {
  return (
    <>
      <SiteHeader />
      <main id="main" className="flex flex-1 flex-col page-fade">
        <EndScreen
          kind="done"
          actions={
            <form action={signOutAction}>
              <button type="submit" className={secondaryCta}>
                Sign out
              </button>
            </form>
          }
        />
      </main>
    </>
  );
}
