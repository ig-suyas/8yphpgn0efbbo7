// The app's 404 page (missing URLs, and the second-line answer of admin pages without an admin session).
import type { Metadata } from "next";
import { SiteFooter, SiteHeader } from "@/components/candidate/chrome";
import { NotFoundState } from "@/components/candidate/states";

export const metadata: Metadata = { title: "Page not found" };

export default function NotFound() {
  return (
    <>
      <SiteHeader />
      <main id="main" className="flex flex-1 flex-col">
        <NotFoundState />
      </main>
      <SiteFooter />
    </>
  );
}
