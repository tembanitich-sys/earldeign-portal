/**
 * Break-glass reset for the Super Admin, for when nobody can sign in to reset it from the console.
 *
 * Runs during the build only when SUPER_ADMIN_RESET is set, and only once per value: the value is
 * recorded (hashed) in the audit log, so later deploys with the same value do nothing. To reset again,
 * set a new value. Remove the variable once you have signed in.
 *
 * What it does: sets the password to SEED_INITIAL_PASSWORD (must be changed at next sign-in), clears the
 * lockout and failed attempts, and signs out every session. Two-factor is kept unless
 * SUPER_ADMIN_RESET_2FA=on, in which case the Super Admin enrols a new authenticator at next sign-in.
 */
import "./env";
import { createHash } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { db } from "../src/db";
import { auditLog, sessions, users } from "../src/db/schema";
import { audit } from "../src/lib/audit";
import { hashPassword } from "../src/lib/passwords";

async function main() {
  const value = process.env.SUPER_ADMIN_RESET?.trim();
  if (!value) process.exit(0);
  const resetId = createHash("sha256").update(value).digest("hex").slice(0, 16);
  const pw = process.env.SEED_INITIAL_PASSWORD;
  if (!pw) { console.log("SUPER_ADMIN_RESET is set but SEED_INITIAL_PASSWORD is not, so nothing was reset."); process.exit(0); }

  const email = (process.env.SEED_SUPER_ADMIN_EMAIL ?? "tich@earldeign.com").toLowerCase();
  const [u] = await db.select().from(users).where(sql`lower(${users.email}) = ${email}`);
  if (!u || !u.isSuperAdmin) { console.log(`Super Admin reset: no Super Admin with ${email}, nothing done.`); process.exit(0); }

  const [used] = await db.select({ id: auditLog.id }).from(auditLog).where(and(
    eq(auditLog.action, "user.super_admin_reset"), sql`${auditLog.after}->>'resetId' = ${resetId}`));
  if (used) { console.log("Super Admin reset: this SUPER_ADMIN_RESET value was already used, nothing done. Remove the variable."); process.exit(0); }

  const reset2fa = process.env.SUPER_ADMIN_RESET_2FA === "on";
  await db.transaction(async (tx) => {
    await tx.update(users).set({
      passwordHash: await hashPassword(pw), mustChangePassword: true, failedLogins: 0, lockedUntil: null,
      ...(reset2fa ? { totpSecret: null, totpEnabled: false } : {}),
    }).where(eq(users.id, u.id));
    await tx.delete(sessions).where(eq(sessions.userId, u.id));
    await audit(tx, { actorId: null, action: "user.super_admin_reset", entityType: "user", entityId: u.id,
      after: { resetId, by: "build: SUPER_ADMIN_RESET", twoFactorReset: reset2fa } });
  });
  // Never print the password: build logs are visible to anyone with project access.
  console.log(`Super Admin reset done for ${email}: password set to SEED_INITIAL_PASSWORD (change at next sign-in), lockout cleared, sessions ended${reset2fa ? ", two-factor cleared" : ", two-factor kept"}.`);
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });
