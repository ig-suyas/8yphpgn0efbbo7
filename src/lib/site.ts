// Site identity and privacy. The whole demo is private and never indexed: noindex meta (root layout),
// an X-Robots-Tag header on every response (next.config and the proxy) and robots.txt disallow-all.

export const SITE_NAME = "Workforce";
export const SITE_DESCRIPTION =
  "Workforce gives every applicant a real first interview with an AI interviewer and hands your hiring team a scored report. A person makes every decision.";

/** Page metadata robots (root layout). */
export const ROBOTS = { index: false, follow: false, nocache: true, googleBot: { index: false, follow: false } } as const;

/** Response header sent on every path (next.config headers and the proxy's own responses). */
export const X_ROBOTS_TAG = "noindex, nofollow, noarchive";
