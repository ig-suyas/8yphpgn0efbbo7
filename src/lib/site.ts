// Site-wide privacy settings: the whole demo is private and never indexed.

/** Page metadata robots (root layout). */
export const ROBOTS = { index: false, follow: false, nocache: true, googleBot: { index: false, follow: false } } as const;

/** Response header sent on every path (next.config headers and the proxy's own responses). */
export const X_ROBOTS_TAG = "noindex, nofollow, noarchive";
