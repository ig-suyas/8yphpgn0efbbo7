// Pure session check (no Auth.js import) so it can be unit-tested.
import { HttpError } from "@/server/http";
import type { AppSessionUser } from "./config";

export function checkUser(user: Partial<AppSessionUser> | null | undefined): AppSessionUser {
  if (!user?.id || !user.email) throw new HttpError(401, "unauthenticated", "Please sign in to continue.");
  if (user.emailVerified !== true) throw new HttpError(403, "email_not_verified", "Your Google email is not verified.");
  if (user.consented !== true) {
    throw new HttpError(403, "consent_required", "Please accept the demo notice on the sign-in page first.");
  }
  return user as AppSessionUser;
}
