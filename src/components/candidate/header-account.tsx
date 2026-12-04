// Server component: the header's account slot. Reads the session (so it must sit inside <Suspense>).
// Signed-in, consented users get the shared account menu (admins also get an "Admin" link);
// everyone else gets a quiet "Sign in" link.
import { io } from "next/cache";
import { AccountMenu } from "@/components/admin/admin-header";
import { isAdmin } from "@/server/auth/admin";
import type { AppSessionUser } from "@/server/auth/config";
import { SignInLink } from "./chrome";

export async function readSessionUser(): Promise<AppSessionUser | null> {
  // Auth.js makes random values while reading a session: only ever per request, never while prerendering.
  await io();
  const { auth } = await import("@/server/auth");
  const u = (await auth())?.user as Partial<AppSessionUser> | undefined;
  if (!u?.id || !u.email || u.emailVerified !== true || u.consented !== true) return null;
  return u as AppSessionUser;
}

export async function HeaderAccount({ hideSignIn = false }: { hideSignIn?: boolean }) {
  const user = await readSessionUser();
  if (!user) return hideSignIn ? null : <SignInLink />;
  return (
    <AccountMenu
      user={{ name: user.name ?? null, email: user.email, image: user.image ?? null }}
      links={isAdmin(user) ? [{ href: "/admin", label: "Admin" }] : []}
    />
  );
}
