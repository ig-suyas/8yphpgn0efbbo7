// Admin check: the signed-in email is verified and listed in ADMIN_EMAILS (case-insensitive).
// Server-side only. Never trust a client-supplied flag.

export function parseAdminEmails(raw: string | undefined): Set<string> {
  return new Set(
    (raw ?? "")
      .split(",")
      .map((e) => e.trim().toLowerCase())
      .filter((e) => /^[^@\s]+@[^@\s]+$/.test(e)),
  );
}

export interface AdminCandidate {
  email?: string | null;
  emailVerified?: boolean | null;
}

export function isAdmin(
  user: AdminCandidate | null | undefined,
  admins: Set<string> = parseAdminEmails(process.env.ADMIN_EMAILS),
): boolean {
  if (!user?.email || user.emailVerified !== true) return false;
  return admins.has(user.email.trim().toLowerCase());
}
