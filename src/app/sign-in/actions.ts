"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { CONSENT_COOKIE } from "@/server/auth/config";
import { signIn, signOut } from "@/server/auth";
import { LIMITS, checkRate, clientIp } from "@/server/rate-limit";

/** The candidate read the demo notice and chose to continue: remember that, then go to Google. */
export async function continueWithGoogle() {
  // A form action cannot answer 429, so a limited visitor gets the sign-in page with a calm note.
  const rate = await checkRate(LIMITS.signIn, { ip: clientIp(await headers()) });
  if (!rate.ok) redirect("/sign-in?error=rate_limited");
  (await cookies()).set(CONSENT_COOKIE, "1", {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 10 * 60,
  });
  await signIn("google", { redirectTo: "/start" });
}

export async function signOutAction() {
  await signOut({ redirectTo: "/sign-in" });
}
