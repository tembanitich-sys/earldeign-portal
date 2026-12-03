/**
 * Two-factor sign-in: authenticator app (TOTP) or a one-time code sent by email, plus backup codes.
 *
 * Rules (DECISIONS.md 22):
 *  - Each person chooses their method; the authenticator is recommended. Either can be switched later.
 *  - Email codes: 6 digits, valid 10 minutes, single use, at most 5 wrong tries per code. At most 5 codes per
 *    15 minutes per person and purpose, and "send again" at most every 30 seconds. A new code cancels the earlier ones. Only an HMAC is stored.
 *  - People on email codes cannot reset their own password by email (password-reset.ts): otherwise access to
 *    their mailbox alone would open the account. The Super Admin resets it.
 *  - Backup codes: 8 single-use codes, shown once, stored as hashes. Generating new ones cancels the old.
 */
import crypto from "node:crypto";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { verify as verifyTotp } from "otplib";
import type { Executor } from "@/db";
import { backupCodes, loginCodes, users } from "@/db/schema";
import { audit } from "@/lib/audit";
import { DomainError } from "@/lib/errors";

export const CODE_MINUTES = 10;
const MAX_TRIES = 5;
const MAX_SENDS = 5;
const SEND_WINDOW_MINUTES = 15;
const RESEND_SECONDS = 30;
const BACKUP_COUNT = 8;

export type Purpose = "signin" | "setup";
export type CodeMail = { to: string; subject: string; text: string };

const secret = () => process.env.APP_SECRET || "dev-only-secret";
const hmac = (userId: string, code: string) => crypto.createHmac("sha256", secret()).update(`${userId}:${code}`).digest("hex");
const sha = (t: string) => crypto.createHash("sha256").update(t).digest("hex");

/** Masks an address for display: t***@earldeign.com */
export function maskEmail(email: string) {
  const [local, domain] = email.split("@");
  return `${local.slice(0, 1)}${"*".repeat(Math.max(2, Math.min(local.length - 1, 6)))}@${domain}`;
}

/** Creates a code and returns the email to send. Throws a DomainError when sending too often. */
export async function issueEmailCode(db: Executor, input: { userId: string; purpose: Purpose; sessionId: string | null; ip: string | null; atSignIn?: boolean }): Promise<CodeMail> {
  const [u] = await db.select().from(users).where(eq(users.id, input.userId));
  if (!u || !u.active) throw new DomainError("This account cannot sign in.");
  const now = Date.now();
  const recent = await db.select({ createdAt: loginCodes.createdAt }).from(loginCodes)
    .where(and(eq(loginCodes.userId, u.id), eq(loginCodes.purpose, input.purpose), gt(loginCodes.createdAt, new Date(now - SEND_WINDOW_MINUTES * 60_000))))
    .orderBy(sql`${loginCodes.createdAt} desc`);
  // A fresh password sign-in always gets a code (within the cap): the 30-second gap only stops repeated "send again".
  if (!input.atSignIn && recent.length && now - recent[0].createdAt.getTime() < RESEND_SECONDS * 1000) {
    throw new DomainError(`A code was sent less than ${RESEND_SECONDS} seconds ago. Check your inbox and spam folder, then try again in a moment.`);
  }
  if (recent.length >= MAX_SENDS) throw new DomainError(`Too many codes requested. Wait ${SEND_WINDOW_MINUTES} minutes, or use a backup code.`);

  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
  await db.update(loginCodes).set({ usedAt: new Date() }).where(and(eq(loginCodes.userId, u.id), eq(loginCodes.purpose, input.purpose), isNull(loginCodes.usedAt)));
  await db.insert(loginCodes).values({
    userId: u.id, purpose: input.purpose, sessionId: input.sessionId, codeHash: hmac(u.id, code),
    expiresAt: new Date(now + CODE_MINUTES * 60_000), ip: input.ip,
  });
  await audit(db, { actorId: u.id, action: input.purpose === "signin" ? "login.email_code_sent" : "user.2fa_email_setup_code_sent", entityType: "user", entityId: u.id, ip: input.ip });
  const what = input.purpose === "signin" ? "sign in to" : "turn on email codes for";
  return {
    to: u.email,
    subject: `${code} is your Earldeign portal code`,
    text: [
      `Hello ${u.name},`,
      "",
      `Your code to ${what} the Earldeign portal is:`,
      "",
      `    ${code}`,
      "",
      `It works once and expires in ${CODE_MINUTES} minutes. Never share it: nobody from Earldeign or Bullion will ask you for it.`,
      `If you did not just sign in, someone may know your password: change it, and tell the Super Admin.`,
      "",
      "Earldeign Investments (Pvt) Ltd",
    ].join("\n"),
  };
}

/** Checks a code. Counts the try; a code is spent after 5 wrong tries. */
export async function checkEmailCode(db: Executor, input: { userId: string; purpose: Purpose; sessionId: string | null; code: string }): Promise<boolean> {
  const code = input.code.replace(/\s/g, "");
  const conds = [eq(loginCodes.userId, input.userId), eq(loginCodes.purpose, input.purpose), isNull(loginCodes.usedAt), gt(loginCodes.expiresAt, new Date())];
  if (input.sessionId) conds.push(eq(loginCodes.sessionId, input.sessionId));
  const [row] = await db.select().from(loginCodes).where(and(...conds)).orderBy(sql`${loginCodes.createdAt} desc`).limit(1);
  if (!row) return false;
  const ok = /^\d{6}$/.test(code) && crypto.timingSafeEqual(Buffer.from(row.codeHash), Buffer.from(hmac(input.userId, code)));
  if (ok) {
    const [claimed] = await db.update(loginCodes).set({ usedAt: new Date() }).where(and(eq(loginCodes.id, row.id), isNull(loginCodes.usedAt))).returning();
    return Boolean(claimed);
  }
  const tries = row.attempts + 1;
  await db.update(loginCodes).set({ attempts: tries, usedAt: tries >= MAX_TRIES ? new Date() : null }).where(eq(loginCodes.id, row.id));
  return false;
}

export async function checkTotp(secretKey: string | null, code: string) {
  if (!secretKey || !/^\d{6}$/.test(code)) return false;
  return (await verifyTotp({ secret: secretKey, token: code, epochTolerance: 30 })).valid;
}

// ---------------------------------------------------------------- backup codes

const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no 0/O, 1/I/L
const normaliseBackup = (c: string) => c.toUpperCase().replace(/[^A-Z0-9]/g, "");

export function looksLikeBackupCode(c: string) {
  return normaliseBackup(c).length === 8 && !/^\d+$/.test(normaliseBackup(c));
}

/** Replaces the person's backup codes and returns the new ones, to show once. */
export async function newBackupCodes(db: Executor, userId: string, ip: string | null): Promise<string[]> {
  const codes = Array.from({ length: BACKUP_COUNT }, () => {
    const s = Array.from({ length: 8 }, () => ALPHABET[crypto.randomInt(0, ALPHABET.length)]).join("");
    return `${s.slice(0, 4)}-${s.slice(4)}`;
  });
  await db.delete(backupCodes).where(eq(backupCodes.userId, userId));
  await db.insert(backupCodes).values(codes.map((c) => ({ userId, codeHash: sha(`${userId}:${normaliseBackup(c)}`) })));
  await audit(db, { actorId: userId, action: "user.backup_codes_generated", entityType: "user", entityId: userId, ip });
  return codes;
}

/** Uses a backup code: true if it was valid and unused. */
export async function useBackupCode(db: Executor, userId: string, code: string): Promise<boolean> {
  const [row] = await db.update(backupCodes).set({ usedAt: new Date() })
    .where(and(eq(backupCodes.userId, userId), eq(backupCodes.codeHash, sha(`${userId}:${normaliseBackup(code)}`)), isNull(backupCodes.usedAt)))
    .returning();
  return Boolean(row);
}

export async function backupCodesLeft(db: Executor, userId: string): Promise<number> {
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(backupCodes).where(and(eq(backupCodes.userId, userId), isNull(backupCodes.usedAt)));
  return n;
}

/** Turns two-factor on with the chosen method (first set-up or a switch). */
export async function setTwoFactorMethod(db: Executor, input: { userId: string; method: "totp" | "email"; ip: string | null }) {
  const [u] = await db.select().from(users).where(eq(users.id, input.userId));
  if (!u) throw new DomainError("Account not found.");
  if (input.method === "totp" && !u.pendingTotpSecret) throw new DomainError("Reload this page to get a new set-up code.");
  const before = { enabled: u.totpEnabled, method: u.twoFactorMethod };
  await db.update(users).set(input.method === "totp"
    ? { totpEnabled: true, twoFactorMethod: "totp", totpSecret: u.pendingTotpSecret, pendingTotpSecret: null }
    : { totpEnabled: true, twoFactorMethod: "email", totpSecret: null, pendingTotpSecret: null }).where(eq(users.id, u.id));
  await audit(db, { actorId: u.id, action: u.totpEnabled ? "user.2fa_method_changed" : "user.2fa_enabled", entityType: "user", entityId: u.id, before, after: { enabled: true, method: input.method }, ip: input.ip });
  return { switched: u.totpEnabled, user: u };
}
