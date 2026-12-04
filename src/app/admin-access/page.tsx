// The admin password page. Never visited directly (the proxy answers 404 to /admin-access): the proxy
// rewrites an admin page here when the visitor has no admin session, keeping the requested address.
import type { Metadata } from "next";
import { PasswordGate } from "@/components/admin/password-gate";

export const metadata: Metadata = {
  title: "Admin · Workforce",
  robots: { index: false, follow: false },
};

export default function AdminAccessPage() {
  return <PasswordGate />;
}
