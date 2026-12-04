// Admin area. The proxy shows the password page to anyone without an admin session; this checks again on the server.
import type { Metadata } from "next";
import { AdminHeader } from "@/components/admin/admin-header";
import { AdminMotion } from "@/components/admin/motion";
import { requireAdminPage } from "@/server/admin/guard";

// Admin pages read the session and live data on every request.
export const instant = false;

export const metadata: Metadata = {
  title: { default: "Review · Workforce", template: "%s · Workforce review" },
  robots: { index: false, follow: false },
};

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const admin = await requireAdminPage();
  return (
    <AdminMotion>
      <AdminHeader user={admin} />
      <main id="main" className="mx-auto w-full max-w-[1200px] flex-1 px-4 pb-24 pt-10 sm:px-6 lg:px-10 lg:pt-14">
        {children}
      </main>
    </AdminMotion>
  );
}
