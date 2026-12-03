"use server";

import { cookies } from "next/headers";
import { CONSENT_COOKIE } from "@/server/auth/config";
import { signIn, signOut } from "@/server/auth";

/** The candidate read the demo notice and chose to continue: remember that, then go to Google. */
export async function continueWithGoogle() {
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
