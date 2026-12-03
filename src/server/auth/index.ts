// Full Auth.js setup (Node runtime): upserts the user in the database on sign-in.
import NextAuth from "next-auth";
import { cookies } from "next/headers";
import { upsertUserOnSignIn } from "@/server/db/repo";
import { CONSENT_COOKIE, authConfig, type AppToken } from "./config";

export const { handlers, auth, signIn, signOut } = NextAuth({
  ...authConfig,
  callbacks: {
    ...authConfig.callbacks,
    async jwt({ token, account, profile }) {
      // `account` and `profile` are only present right after a sign-in.
      if (account && profile?.email) {
        const consent = (await cookies()).get(CONSENT_COOKIE)?.value === "1";
        const user = await upsertUserOnSignIn({
          email: profile.email,
          name: typeof profile.name === "string" ? profile.name : null,
          image: typeof profile.picture === "string" ? profile.picture : null,
          consent,
        });
        const t = token as typeof token & AppToken;
        t.uid = user.id;
        t.email = profile.email.toLowerCase();
        t.emailVerified = profile.email_verified === true;
        t.consented = user.consentAt !== null;
      }
      return token;
    },
  },
});
