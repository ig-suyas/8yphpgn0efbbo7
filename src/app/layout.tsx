import type { Metadata, Viewport } from "next";
import { Fraunces, Inter } from "next/font/google";
import { Suspense } from "react";
import { VisitPing } from "@/components/visit-ping";
import { ROBOTS } from "@/lib/site";
import "./globals.css";

const fraunces = Fraunces({
  variable: "--font-fraunces",
  subsets: ["latin"],
  display: "swap",
});

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
  display: "swap",
});

export const metadata: Metadata = {
  title: { default: "Workforce", template: "%s · Workforce" },
  description: "A private demo of an AI screening interview. The interviewer is an AI; a person reviews every report.",
  applicationName: "Workforce",
  // Private demo: never indexed or followed (also the X-Robots-Tag header and robots.txt).
  robots: ROBOTS,
  referrer: "strict-origin-when-cross-origin",
  formatDetection: { telephone: false, email: false, address: false },
};

export const viewport: Viewport = {
  themeColor: "#f6f3ee",
  colorScheme: "light",
  width: "device-width",
  initialScale: 1,
  // Android: the keyboard resizes the layout so the answer box stays visible (iOS uses visualViewport).
  interactiveWidget: "resizes-content",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={`${fraunces.variable} ${inter.variable} h-full antialiased`}
    >
      <body className="flex min-h-full flex-col bg-paper text-ink">
        {children}
        <Suspense fallback={null}>
          <VisitPing />
        </Suspense>
      </body>
    </html>
  );
}
