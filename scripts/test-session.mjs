// Test sessions for local checks: fake users (example.test) written to the database and a session
// cookie signed with a throwaway secret that only the locally started test server knows. This cannot
// sign anyone in to a server that uses a different AUTH_SECRET. `cleanup()` removes every row.
import { randomBytes, randomUUID } from "node:crypto";
import postgres from "postgres";
import { encode } from "next-auth/jwt";

export const SESSION_COOKIE = "authjs.session-token";

export function createTestSessions(databaseUrl) {
  const sql = postgres(databaseUrl, { prepare: false, max: 1, connect_timeout: 15, onnotice: () => {} });
  const secret = randomBytes(32).toString("base64");
  const run = randomBytes(4).toString("hex");
  const userIds = [];
  const emails = { candidate: `qa-candidate-${run}@example.test`, admin: `qa-admin-${run}@example.test` };

  return {
    secret,
    emails,
    sql,
    /** Insert a fake, consented user. */
    async user(kind) {
      const id = randomUUID();
      await sql`insert into users (id, email, name, consent_at, is_demo) values (${id}, ${emails[kind]}, ${`QA ${kind}`}, now(), true)`;
      userIds.push(id);
      return { id, email: emails[kind], name: `QA ${kind}` };
    },
    /** The signed session cookie value for a user. */
    token(user, cookieName = SESSION_COOKIE) {
      return encode({
        secret,
        salt: cookieName,
        maxAge: 60 * 60,
        token: { uid: user.id, sub: user.id, email: user.email, name: user.name, emailVerified: true, consented: true },
      });
    },
    async cleanup() {
      try {
        // Interviews, turns, reports and overrides cascade from the users.
        if (userIds.length) await sql`delete from users where id in ${sql(userIds)}`;
        await sql`delete from admin_audit where actor_email = ${emails.admin}`;
      } finally {
        await sql.end({ timeout: 5 });
      }
    },
  };
}
