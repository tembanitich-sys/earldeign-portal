"use server";

import { redirect } from "next/navigation";
import { and, eq, gt, sql } from "drizzle-orm";
import { generateSecret } from "otplib";
import { db } from "@/db";
import { auditLog, users } from "@/db/schema";
import { audit } from "@/lib/audit";
import { DomainError } from "@/lib/errors";
import { checkPasswordPolicy, hashPassword, verifyPassword } from "@/lib/passwords";
import { clientIp, createSession, destroySession, getSession, markTwoFactorPassed } from "@/lib/session";
import { fail, s } from "@/lib/actions";
import type { FormState } from "@/components/forms";

const MAX_FAILED = 5;
const LOCK_MINUTES = 15;

export async function loginAction(_: FormState, fd: FormData): Promise<FormState> {
  const email = s(fd, "email").toLowerCase();
  const password = String(fd.get("password") ?? "");
  const ip = await clientIp();
  const generic = "The email or password is not right. Check both and try again.";
  try {
    if (!email || !password) return { error: "Enter your email and password." };
    const [u] = await db.select().from(users).where(sql`lower(${users.email}) = ${email}`);
    if (!u || !u.active) {
      await audit(db, { action: "login.failed", entityType: "user", entityId: email, ip });
      return { error: generic };
    }
    if (u.lockedUntil && u.lockedUntil > new Date()) {
      return { error: `This account is locked after repeated failed sign-ins. Try again after ${u.lockedUntil.toLocaleTimeString("en-GB", { timeZone: "Africa/Harare", hour: "2-digit", minute: "2-digit" })}, or use "Forgotten your password?" to reset it.` };
    }
    if (!(await verifyPassword(u.passwordHash, password))) {
      const failed = u.failedLogins + 1;
      await db.update(users).set({ failedLogins: failed, lockedUntil: failed >= MAX_FAILED ? new Date(Date.now() + LOCK_MINUTES * 60_000) : null }).where(eq(users.id, u.id));
      await audit(db, { actorId: u.id, action: "login.failed", entityType: "user", entityId: u.id, ip });
      return { error: failed >= MAX_FAILED ? `Too many failed attempts. The account is locked for ${LOCK_MINUTES} minutes.` : generic };
    }
    await db.update(users).set({ failedLogins: 0, lockedUntil: null }).where(eq(users.id, u.id));
    const sessionId = await createSession(u.id, false);
    await audit(db, { actorId: u.id, action: "login.password_ok", entityType: "user", entityId: u.id, ip });
    if (u.totpEnabled && u.twoFactorMethod === "email") await sendSignInCode(u.id, sessionId, ip);
  } catch (e) {
    return fail(e);
  }
  redirect("/");
}

/** Sends a sign-in code after the reply, so a slow mail server does not hold up the page. A rate limit is not an error here. */
async function sendSignInCode(userId: string, sessionId: string, ip: string | null) {
  const { issueEmailCode } = await import("@/services/two-factor");
  try {
    const mail = await issueEmailCode(db, { userId, purpose: "signin", sessionId, ip, atSignIn: true });
    const { after } = await import("next/server");
    const { sendMail } = await import("@/lib/mailer");
    after(async () => { await sendMail(mail.to, mail.subject, mail.text); });
  } catch (e) {
    if (!(e instanceof DomainError)) throw e;
  }
}

const MAX_2FA_FAILS = 10;

/** Second step at sign-in: the authenticator code, the emailed code, or a backup code, all in one box. */
export async function verifyTotpAction(_: FormState, fd: FormData): Promise<FormState> {
  const s0 = await getSession();
  if (!s0) redirect("/login");
  const ip = await clientIp();
  const raw = s(fd, "code").trim();
  const u = s0.user;
  const { checkEmailCode, checkTotp, looksLikeBackupCode, useBackupCode, backupCodesLeft } = await import("@/services/two-factor");
  let ok = false;
  let usedBackup = false;
  if (looksLikeBackupCode(raw)) {
    ok = await useBackupCode(db, u.id, raw);
    usedBackup = ok;
  } else {
    const code = raw.replace(/\s/g, "");
    if (!/^\d{6}$/.test(code)) return { error: u.twoFactorMethod === "email" ? "Enter the 6-digit code from the email, or one of your backup codes." : "Enter the 6-digit code from your authenticator app, or one of your backup codes." };
    ok = u.twoFactorMethod === "email"
      ? await checkEmailCode(db, { userId: u.id, purpose: "signin", sessionId: s0.session.id, code })
      : await checkTotp(u.totpSecret, code);
  }
  await audit(db, { actorId: u.id, action: ok ? (usedBackup ? "login.2fa_backup_code_used" : "login.2fa_ok") : "login.2fa_failed", entityType: "user", entityId: u.id, ip });
  if (!ok) {
    const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(auditLog)
      .where(and(eq(auditLog.action, "login.2fa_failed"), eq(auditLog.entityId, u.id), gt(auditLog.at, new Date(Date.now() - LOCK_MINUTES * 60_000))));
    if (n >= MAX_2FA_FAILS) {
      await db.update(users).set({ lockedUntil: new Date(Date.now() + LOCK_MINUTES * 60_000) }).where(eq(users.id, u.id));
      await destroySession();
      redirect("/login?locked=1");
    }
    return { error: u.twoFactorMethod === "email"
      ? "That code is not right or has expired. Use the latest code we emailed, or send a new one."
      : "That code is not right or has expired. Enter the current code shown in your app." };
  }
  await markTwoFactorPassed();
  if (usedBackup) {
    const left = await backupCodesLeft(db, u.id);
    redirect(`/account/security?backup=${left}`);
  }
  redirect("/");
}

export async function resendSignInCodeAction(_: FormState): Promise<FormState> {
  const s0 = await getSession();
  if (!s0) redirect("/login");
  if (!s0.user.totpEnabled || s0.user.twoFactorMethod !== "email") return { error: "Your account does not use email codes." };
  try {
    const { issueEmailCode, maskEmail } = await import("@/services/two-factor");
    const mail = await issueEmailCode(db, { userId: s0.user.id, purpose: "signin", sessionId: s0.session.id, ip: await clientIp() });
    const { sendMail } = await import("@/lib/mailer");
    const sent = await sendMail(mail.to, mail.subject, mail.text);
    if (!sent) return { error: "The email could not be sent right now. Try again in a minute, or use a backup code." };
    return { ok: `A new code is on its way to ${maskEmail(s0.user.email)}. Earlier codes no longer work.` };
  } catch (e) {
    return fail(e);
  }
}

export async function changePasswordAction(_: FormState, fd: FormData): Promise<FormState> {
  const s0 = await getSession();
  if (!s0) redirect("/login");
  try {
    const current = String(fd.get("current") ?? "");
    const next = String(fd.get("next") ?? "");
    const confirm = String(fd.get("confirm") ?? "");
    if (!(await verifyPassword(s0.user.passwordHash, current))) throw new DomainError("Your current password is not right.");
    if (next !== confirm) throw new DomainError("The new passwords do not match.");
    if (next === current) throw new DomainError("Choose a password different from the current one.");
    checkPasswordPolicy(next);
    await db.update(users).set({ passwordHash: await hashPassword(next), mustChangePassword: false }).where(eq(users.id, s0.user.id));
    await audit(db, { actorId: s0.user.id, action: "user.password_changed", entityType: "user", entityId: s0.user.id, ip: await clientIp() });
  } catch (e) {
    return fail(e);
  }
  redirect("/");
}

/** Authenticator key for a first set-up or a switch: kept as pending until the first code is confirmed. */
export async function startTotpEnrolment() {
  const s0 = await getSession();
  if (!s0) redirect("/login");
  if (s0.user.pendingTotpSecret) return s0.user.pendingTotpSecret;
  const secret = generateSecret();
  await db.update(users).set({ pendingTotpSecret: secret }).where(eq(users.id, s0.user.id));
  return secret;
}

/** A switch of method needs the current password, so an unattended open session cannot change it. */
async function checkSwitchPassword(user: { totpEnabled: boolean; passwordHash: string }, fd: FormData) {
  if (!user.totpEnabled) return;
  if (!(await verifyPassword(user.passwordHash, String(fd.get("password") ?? "")))) throw new DomainError("Your current password is not right.");
}

async function afterMethodSet(method: "totp" | "email", switched: boolean, user: { email: string; name: string }) {
  await markTwoFactorPassed();
  if (switched) {
    const { after } = await import("next/server");
    const { sendMail } = await import("@/lib/mailer");
    const label = method === "email" ? "codes sent to this email address" : "an authenticator app";
    after(async () => {
      await sendMail(user.email, "Your Earldeign portal sign-in method changed", [
        `Hello ${user.name},`, "",
        `Your Earldeign portal account now uses ${label} for the second step at sign-in.`,
        ...(method === "email" ? ["", "With email codes, your password can only be reset by the Super Admin, not by an email link."] : []),
        "", "If you did not make this change, tell the Super Admin immediately.", "", "Earldeign Investments (Pvt) Ltd",
      ].join("\n"));
    });
  }
  redirect(switched ? "/account/security?changed=1" : "/account/backup-codes?new=1");
}

export async function confirmTotpAction(_: FormState, fd: FormData): Promise<FormState> {
  const s0 = await getSession();
  if (!s0) redirect("/login");
  if (s0.user.totpEnabled && !s0.session.twoFactorPassed) redirect("/login/verify");
  let result: Awaited<ReturnType<typeof import("@/services/two-factor").setTwoFactorMethod>>;
  try {
    const { checkTotp, setTwoFactorMethod } = await import("@/services/two-factor");
    await checkSwitchPassword(s0.user, fd);
    const code = s(fd, "code").replace(/\s/g, "");
    if (!s0.user.pendingTotpSecret) throw new DomainError("Reload this page to get a new set-up code.");
    if (!/^\d{6}$/.test(code)) throw new DomainError("Enter the 6-digit code from your authenticator app.");
    if (!(await checkTotp(s0.user.pendingTotpSecret, code))) throw new DomainError("That code is not right. Check the time on your phone is set automatically and enter the current code.");
    result = await setTwoFactorMethod(db, { userId: s0.user.id, method: "totp", ip: await clientIp() });
  } catch (e) {
    return fail(e);
  }
  await afterMethodSet("totp", result.switched, s0.user);
  return undefined;
}

export async function sendSetupEmailCodeAction(_: FormState): Promise<FormState> {
  const s0 = await getSession();
  if (!s0) redirect("/login");
  if (s0.user.totpEnabled && !s0.session.twoFactorPassed) redirect("/login/verify");
  try {
    const { issueEmailCode, maskEmail } = await import("@/services/two-factor");
    const mail = await issueEmailCode(db, { userId: s0.user.id, purpose: "setup", sessionId: s0.session.id, ip: await clientIp() });
    const { sendMail } = await import("@/lib/mailer");
    if (!(await sendMail(mail.to, mail.subject, mail.text))) return { error: "The email could not be sent right now. Try again in a minute, or use an authenticator app instead." };
    return { ok: `A code is on its way to ${maskEmail(s0.user.email)}. It expires in 10 minutes. Check the spam folder too.` };
  } catch (e) {
    return fail(e);
  }
}

export async function confirmEmailCodeAction(_: FormState, fd: FormData): Promise<FormState> {
  const s0 = await getSession();
  if (!s0) redirect("/login");
  if (s0.user.totpEnabled && !s0.session.twoFactorPassed) redirect("/login/verify");
  let result: Awaited<ReturnType<typeof import("@/services/two-factor").setTwoFactorMethod>>;
  try {
    const { checkEmailCode, setTwoFactorMethod } = await import("@/services/two-factor");
    await checkSwitchPassword(s0.user, fd);
    const code = s(fd, "code").replace(/\s/g, "");
    if (!/^\d{6}$/.test(code)) throw new DomainError("Enter the 6-digit code from the email.");
    if (!(await checkEmailCode(db, { userId: s0.user.id, purpose: "setup", sessionId: s0.session.id, code }))) throw new DomainError("That code is not right or has expired. Send a new code and use the latest one.");
    result = await setTwoFactorMethod(db, { userId: s0.user.id, method: "email", ip: await clientIp() });
  } catch (e) {
    return fail(e);
  }
  await afterMethodSet("email", result.switched, s0.user);
  return undefined;
}

export async function newBackupCodesAction(_: { codes?: string[]; error?: string } | undefined): Promise<{ codes?: string[]; error?: string }> {
  const s0 = await getSession();
  if (!s0) redirect("/login");
  if (!s0.user.totpEnabled || !s0.session.twoFactorPassed) return { error: "Turn on two-factor sign-in first." };
  const { newBackupCodes } = await import("@/services/two-factor");
  return { codes: await newBackupCodes(db, s0.user.id, await clientIp()) };
}

export async function logoutAction(fd?: FormData) {
  const s0 = await getSession();
  if (s0) await audit(db, { actorId: s0.user.id, action: "logout", entityType: "user", entityId: s0.user.id });
  await destroySession();
  const jv = fd ? String(fd.get("jv") ?? "") : "";
  redirect(/^[a-z][a-z0-9-]{1,30}$/.test(jv) ? `/login?jv=${jv}` : "/login");
}

export async function updateProfileAction(_: FormState, fd: FormData): Promise<FormState> {
  const s0 = await getSession();
  if (!s0) redirect("/login");
  try {
    const { updateOwnProfile } = await import("@/services/admin");
    await updateOwnProfile(db, s0.user.id, { name: s(fd, "name"), phone: s(fd, "phone"), smsEnabled: s(fd, "smsEnabled") === "1" }, await clientIp());
  } catch (e) {
    return fail(e);
  }
  return { ok: "Your profile is saved." };
}

const jvParam = (fd: FormData) => {
  const jv = s(fd, "jv");
  return /^[a-z][a-z0-9-]{1,30}$/.test(jv) ? jv : null;
};

export async function forgotPasswordAction(_: FormState, fd: FormData): Promise<FormState> {
  const sameAnswer = { ok: "If that email belongs to an active account, a reset link is on its way. It expires in 30 minutes. Check the spam folder too." };
  try {
    const { requestPasswordReset } = await import("@/services/password-reset");
    const { appUrl } = await import("@/lib/notify");
    const mail = await requestPasswordReset(db, { email: s(fd, "email"), ip: await clientIp(), baseUrl: appUrl(), jv: jvParam(fd) });
    if (mail) {
      // Send after the reply so the response time is the same for registered and unknown addresses.
      const { after } = await import("next/server");
      const { sendMail } = await import("@/lib/mailer");
      after(async () => { await sendMail(mail.to, mail.subject, mail.text); });
    }
  } catch (e) {
    return fail(e);
  }
  return sameAnswer;
}

export async function resetPasswordAction(_: FormState, fd: FormData): Promise<FormState> {
  const jv = jvParam(fd);
  try {
    const { completePasswordReset } = await import("@/services/password-reset");
    const mail = await completePasswordReset(db, { token: s(fd, "token"), next: String(fd.get("next") ?? ""), confirm: String(fd.get("confirm") ?? ""), ip: await clientIp() });
    const { after } = await import("next/server");
    const { sendMail } = await import("@/lib/mailer");
    after(async () => { await sendMail(mail.to, mail.subject, mail.text); });
  } catch (e) {
    return fail(e);
  }
  redirect(jv ? `/login?jv=${jv}&reset=1` : "/login?reset=1");
}
