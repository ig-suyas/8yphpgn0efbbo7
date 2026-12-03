import type { Metadata } from "next";
import { Card, Shell, Wordmark, secondaryButtonClass } from "@/components/ui";
import { signOutAction } from "../sign-in/actions";

export const metadata: Metadata = { title: "Thank you · Workforce" };

// End screen: no result and no score.
export default function DonePage() {
  return (
    <Shell>
      <Wordmark />
      <Card>
        <h1 className="text-2xl font-medium text-ink">Thank you, the team will be in touch.</h1>
        <form action={signOutAction} className="mt-6">
          <button type="submit" className={secondaryButtonClass}>
            Sign out
          </button>
        </form>
      </Card>
    </Shell>
  );
}
