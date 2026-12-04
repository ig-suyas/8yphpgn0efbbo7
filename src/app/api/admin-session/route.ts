// POST /api/admin-session: enter the admin password (sets the signed admin cookie).
// DELETE /api/admin-session: sign out of the admin password session.
// Public by design (it is the way in); same-origin only, rate limited, audited. See password-login.ts.
import { productionAdminDeps } from "@/server/admin/deps";
import { adminLogin, adminSignOut, type LoginDeps } from "@/server/admin/password-login";
import { withRequestId } from "@/server/request-context";

const deps = (): LoginDeps => ({ audit: (a) => productionAdminDeps().admin.insertAudit(a, new Date()) });

export async function POST(req: Request) {
  return withRequestId(req, () => adminLogin(req, deps()));
}

export async function DELETE(req: Request) {
  return withRequestId(req, () => adminSignOut(req, deps()));
}
