/**
 * Forgotten password, by email link.
 *
 * Rules:
 *  - The reply never reveals whether an email is registered (no account discovery).
 *  - The link holds a random token; only its sha256 hash is stored. It works once and expires in 30 minutes.
 *  - Asking again cancels earlier links. At most 3 links per account and 10 requests per IP address per hour.
 *  - A reset does NOT bypass two-factor: users who have it still need their authenticator at sign-in.
 *  - People who sign in with email codes get no reset link (DECISIONS.md 22): their mailbox would then be the only
 *    factor. They get an email saying the Super Admin resets their password instead.
 *  - After a reset: lockout cleared, every session signed out, a "password changed" email sent, all audited.
 */
import crypto from "node:crypto";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import type { Executor } from "@/db";
import { auditLog, passwordResets, sessions, users } from "@/db/schema";
import { audit } from "@/lib/audit";
import { DomainError } from "@/lib/errors";
import { checkPasswordPolicy, hashPassword } from "@/lib/passwords";

export const RESET_MINUTES = 30;
const MAX_PER_USER_HOUR = 3;
const MAX_PER_IP_HOUR = 10;

const sha = (t: string) => crypto.createHash("sha256").update(t).digest("hex");
const hourAgo = () => new Date(Date.now() - 3600_000);

export type ResetMail = { to: string; subject: string; text: string };

/** Returns the email to send, or null when nothing should be sent. Callers answer the same way either way. */
export async function requestPasswordReset(db: Executor, input: { email: string; ip: string | null; baseUrl: string; jv?: string | null }): Promise<ResetMail | null> {
  const email = input.email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new DomainError("Enter a valid email address.");

  if (input.ip) {
    const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(auditLog)
      .where(and(eq(auditLog.action, "password_reset.requested"), eq(auditLog.ip, input.ip), gt(auditLog.at, hourAgo())));
    if (n >= MAX_PER_IP_HOUR) return null;
  }
  const [u] = await db.select().from(users).where(sql`lower(${users.email}) = ${email}`);
  await audit(db, { actorId: u?.id ?? null, action: "password_reset.requested", entityType: "user", entityId: u?.id ?? email, ip: input.ip });
  if (!u || !u.active) return null;

  if (u.totpEnabled && u.twoFactorMethod === "email") {
    const [{ n: told }] = await db.select({ n: sql<number>`count(*)::int` }).from(auditLog)
      .where(and(eq(auditLog.action, "password_reset.blocked_email_codes"), eq(auditLog.entityId, u.id), gt(auditLog.at, hourAgo())));
    await audit(db, { actorId: u.id, action: "password_reset.blocked_email_codes", entityType: "user", entityId: u.id, ip: input.ip });
    if (told >= MAX_PER_USER_HOUR) return null;
    return {
      to: u.email,
      subject: "Resetting your Earldeign portal password",
      text: [
        `Hello ${u.name},`,
        "",
        "Someone asked to reset the password for your Earldeign portal account.",
        "",
        "Your account signs in with codes sent to this email address, so for your protection the password cannot be reset by email link.",
        "Ask the Super Admin to reset it: you will get a temporary password and choose your own at your next sign-in.",
        "",
        "If you did not ask for this, ignore this email: your password stays the same.",
        "",
        "Earldeign Investments (Pvt) Ltd",
      ].join("\n"),
    };
  }

  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(passwordResets)
    .where(and(eq(passwordResets.userId, u.id), gt(passwordResets.createdAt, hourAgo())));
  if (n >= MAX_PER_USER_HOUR) return null;

  const token = crypto.randomBytes(32).toString("base64url");
  const now = new Date();
  await db.update(passwordResets).set({ usedAt: now }).where(and(eq(passwordResets.userId, u.id), isNull(passwordResets.usedAt)));
  await db.insert(passwordResets).values({ userId: u.id, tokenHash: sha(token), expiresAt: new Date(now.getTime() + RESET_MINUTES * 60_000), ip: input.ip });

  const q = new URLSearchParams({ token });
  if (input.jv) q.set("jv", input.jv);
  const link = `${input.baseUrl}/login/reset?${q.toString()}`;
  return {
    to: u.email,
    subject: "Reset your Earldeign portal password",
    text: [
      `Hello ${u.name},`,
      "",
      "Someone asked to reset the password for your Earldeign portal account. To choose a new password, open this link:",
      "",
      link,
      "",
      `The link works once and expires in ${RESET_MINUTES} minutes. If you did not ask for this, ignore this email: your password stays the same.`,
      "",
      "Earldeign Investments (Pvt) Ltd",
    ].join("\n"),
  };
}

/** Whether a link is still usable, for showing the form or a "link expired" message. */
export async function resetTokenValid(db: Executor, token: string): Promise<boolean> {
  if (!token) return false;
  const [r] = await db.select().from(passwordResets).where(eq(passwordResets.tokenHash, sha(token)));
  return Boolean(r && !r.usedAt && r.expiresAt > new Date());
}

export async function completePasswordReset(db: Executor, input: { token: string; next: string; confirm: string; ip: string | null }): Promise<ResetMail> {
  const expired = "This reset link has expired or was already used. Ask for a new one.";
  if (!input.token) throw new DomainError(expired);
  if (input.next !== input.confirm) throw new DomainError("The new passwords do not match.");
  checkPasswordPolicy(input.next);
  const hashed = await hashPassword(input.next);

  return db.transaction(async (tx) => {
    // Claim the token atomically, so two clicks cannot both succeed.
    const [r] = await tx.update(passwordResets).set({ usedAt: new Date() })
      .where(and(eq(passwordResets.tokenHash, sha(input.token)), isNull(passwordResets.usedAt), gt(passwordResets.expiresAt, new Date())))
      .returning();
    if (!r) throw new DomainError(expired);
    const [u] = await tx.select().from(users).where(eq(users.id, r.userId));
    if (!u || !u.active) throw new DomainError(expired);
    if (u.totpEnabled && u.twoFactorMethod === "email") throw new DomainError("Your account signs in with email codes, so its password is reset by the Super Admin. Ask them for a temporary password.");

    await tx.update(users).set({ passwordHash: hashed, mustChangePassword: false, failedLogins: 0, lockedUntil: null }).where(eq(users.id, u.id));
    await tx.update(passwordResets).set({ usedAt: new Date() }).where(and(eq(passwordResets.userId, u.id), isNull(passwordResets.usedAt)));
    await tx.delete(sessions).where(eq(sessions.userId, u.id));
    await audit(tx, { actorId: u.id, action: "user.password_reset", entityType: "user", entityId: u.id, ip: input.ip });
    return {
      to: u.email,
      subject: "Your Earldeign portal password was changed",
      text: [
        `Hello ${u.name},`,
        "",
        `The password for your Earldeign portal account was changed using a reset link${input.ip ? ` (from IP address ${input.ip})` : ""}. You have been signed out everywhere.`,
        "",
        "If this was not you, contact the Super Admin immediately.",
        "",
        "Earldeign Investments (Pvt) Ltd",
      ].join("\n"),
    };
  });
}
