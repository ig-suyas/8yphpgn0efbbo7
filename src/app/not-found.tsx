// The app's 404 page. Also what non-admins see on /admin (by design, the same page as any missing URL).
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
