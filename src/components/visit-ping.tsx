"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";

/** Logs an anonymous visit on each page load / route change. Fire and forget. */
export function VisitPing() {
  const pathname = usePathname();
  useEffect(() => {
    if (!pathname) return;
    fetch("/api/visit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: pathname, referrer: document.referrer || null }),
      keepalive: true,
    }).catch(() => {});
  }, [pathname]);
  return null;
}
