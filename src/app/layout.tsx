import type { Metadata, Viewport } from "next";
import { Hanken_Grotesk } from "next/font/google";
import { Suspense } from "react";
import { VisitPing } from "@/components/visit-ping";
import { ROBOTS, SITE_DESCRIPTION, SITE_NAME } from "@/lib/site";
import "./globals.css";

// One grotesque family, two weights (400 regular, 600 strong).
const grotesk = Hanken_Grotesk({
  variable: "--font-grotesk",
  subsets: ["latin"],
  weight: ["400", "600"],
  display: "swap",
});

export const metadata: Metadata = {
  title: { default: SITE_NAME, template: `%s · ${SITE_NAME}` },
  description: SITE_DESCRIPTION,
  applicationName: SITE_NAME,
  // Private demo: never indexed or followed (also the X-Robots-Tag header and robots.txt).
  robots: ROBOTS,
  referrer: "strict-origin-when-cross-origin",
  formatDetection: { telephone: false, email: false, address: false },
};

export const viewport: Viewport = {
  themeColor: "#f5f3ee",
  colorScheme: "light",
  width: "device-width",
  initialScale: 1,
  // Android: the keyboard resizes the layout so the answer box stays visible (iOS uses visualViewport).
  interactiveWidget: "resizes-content",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${grotesk.variable} h-full antialiased`}>
      <body className="flex min-h-full flex-col bg-paper text-ink">
        {children}
        <Suspense fallback={null}>
          <VisitPing />
        </Suspense>
      </body>
    </html>
  );
}
