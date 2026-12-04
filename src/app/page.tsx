import type { Metadata } from "next";
import { LandingPage } from "@/components/landing/landing-page";
import { SITE_DESCRIPTION, SITE_NAME } from "@/lib/site";
import "./landing.css";

export const metadata: Metadata = {
  title: { absolute: `${SITE_NAME} · A real first interview for every applicant` },
  description: SITE_DESCRIPTION,
};

// Public landing page (the proxy lets signed-out visitors see it).
export default function Home() {
  return <LandingPage live />;
}
