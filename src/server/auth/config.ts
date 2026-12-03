// Auth.js base config: Google only, JWT sessions. No database access here, so the proxy can use it.
// The full config (src/server/auth/index.ts) adds the user upsert on sign-in.
import type { NextAuthConfig } from "next-auth";
import Google from "next-auth/providers/google";

/** Short-lived cookie set when the candidate continues past the demo notice. */
export const CONSENT_COOKIE = "wf_consent";

/** Fields this app keeps in the JWT and session. */
export interface AppToken {
  uid?: string;
  emailVerified?: boolean;
  consented?: boolean;
}

export const authConfig = {
  providers: [
    Google({
      // Minimal scopes only.
      authorization: { params: { scope: "openid email profile" } },
    }),
  ],
  session: { strategy: "jwt", maxAge: 8 * 60 * 60 },
  pages: { signIn: "/sign-in", error: "/sign-in" },
  callbacks: {
    async signIn({ account, profile }) {
      // Only Google accounts with a verified email.
      return account?.provider === "google" && profile?.email_verified === true && typeof profile.email === "string";
    },
    async session({ session, token }) {
      const t = token as typeof token & AppToken;
      return {
        ...session,
        user: {
          ...session.user,
          id: t.uid ?? "",
          email: (token.email ?? "").toLowerCase(),
          emailVerified: t.emailVerified === true,
          consented: t.consented === true,
        },
      };
    },
  },
} satisfies NextAuthConfig;

/** Shape of `session.user` in this app. */
export interface AppSessionUser {
  id: string;
  email: string;
  name?: string | null;
  image?: string | null;
  emailVerified: boolean;
  consented: boolean;
}
