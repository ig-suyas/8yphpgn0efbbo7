// Server-side session guards for route handlers. Deny by default.
import { HttpError } from "@/server/http";
import { isAdmin } from "./admin";
import type { AppSessionUser } from "./config";
import { checkUser } from "./guard";
import { auth } from "./index";

export { checkUser };

export async function requireUser(): Promise<AppSessionUser> {
  const session = await auth();
  return checkUser(session?.user as Partial<AppSessionUser> | undefined);
}

/** Admin = verified session email listed in ADMIN_EMAILS. Checked on the server for every admin route. */
export async function requireAdmin(): Promise<AppSessionUser> {
  const user = await requireUser();
  if (!isAdmin(user)) throw new HttpError(403, "forbidden", "You do not have access to this page.");
  return user;
}
