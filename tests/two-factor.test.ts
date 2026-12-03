import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { loginCodes, users } from "@/db/schema";
import { completePasswordReset, requestPasswordReset } from "@/services/password-reset";
import {
  backupCodesLeft, checkEmailCode, issueEmailCode, looksLikeBackupCode, maskEmail, newBackupCodes, setTwoFactorMethod, useBackupCode,
} from "@/services/two-factor";
import { makeUser } from "./helpers";

const codeOf = (text: string) => text.match(/^\s{4}(\d{6})$/m)![1];
const issue = (userId: string, sessionId = "sess-1", purpose: "signin" | "setup" = "signin") => issueEmailCode(db, { userId, purpose, sessionId, ip: null });
const backdateCodes = (userId: string, seconds: number) =>
  db.update(loginCodes).set({ createdAt: new Date(Date.now() - seconds * 1000) }).where(eq(loginCodes.userId, userId));

describe("Email sign-in codes", () => {
  it("a code works once, only for its own session", async () => {
    const u = await makeUser("Code Once");
    const mail = await issue(u.id);
    expect(mail.to).toBe(u.email);
    expect(mail.subject).toMatch(/^\d{6} is your Earldeign portal code$/);
    const code = codeOf(mail.text);
    expect(await checkEmailCode(db, { userId: u.id, purpose: "signin", sessionId: "other-session", code })).toBe(false);
    expect(await checkEmailCode(db, { userId: u.id, purpose: "signin", sessionId: "sess-1", code })).toBe(true);
    expect(await checkEmailCode(db, { userId: u.id, purpose: "signin", sessionId: "sess-1", code })).toBe(false);
  });

  it("stores no plain code", async () => {
    const u = await makeUser("Code Hash");
    const code = codeOf((await issue(u.id)).text);
    const [row] = await db.select().from(loginCodes).where(eq(loginCodes.userId, u.id));
    expect(row.codeHash).not.toContain(code);
  });

  it("expires after 10 minutes", async () => {
    const u = await makeUser("Code Expiry");
    const code = codeOf((await issue(u.id)).text);
    await db.update(loginCodes).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(loginCodes.userId, u.id));
    expect(await checkEmailCode(db, { userId: u.id, purpose: "signin", sessionId: "sess-1", code })).toBe(false);
  });

  it("is spent after 5 wrong tries, even if the right code comes next", async () => {
    const u = await makeUser("Code Tries");
    const code = codeOf((await issue(u.id)).text);
    const wrong = code === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i++) expect(await checkEmailCode(db, { userId: u.id, purpose: "signin", sessionId: "sess-1", code: wrong })).toBe(false);
    expect(await checkEmailCode(db, { userId: u.id, purpose: "signin", sessionId: "sess-1", code })).toBe(false);
  });

  it("a new code cancels the earlier one; resends are limited", async () => {
    const u = await makeUser("Code Resend");
    const first = codeOf((await issue(u.id)).text);
    await expect(issue(u.id)).rejects.toThrow(/less than 30 seconds/);
    await backdateCodes(u.id, 31);
    const second = codeOf((await issue(u.id)).text);
    expect(await checkEmailCode(db, { userId: u.id, purpose: "signin", sessionId: "sess-1", code: first })).toBe(first === second);
    for (let i = 0; i < 3; i++) { await backdateCodes(u.id, 31); await issue(u.id); }
    await backdateCodes(u.id, 31);
    await expect(issue(u.id)).rejects.toThrow(/Too many codes/);
  });

  it("setup codes and sign-in codes do not mix", async () => {
    const u = await makeUser("Code Purpose");
    const code = codeOf((await issue(u.id, "sess-1", "setup")).text);
    expect(await checkEmailCode(db, { userId: u.id, purpose: "signin", sessionId: "sess-1", code })).toBe(false);
    expect(await checkEmailCode(db, { userId: u.id, purpose: "setup", sessionId: "sess-1", code })).toBe(true);
  });

  it("masks the address", () => {
    expect(maskEmail("tich@earldeign.com")).toBe("t***@earldeign.com");
  });
});

describe("Choosing and switching the method", () => {
  it("turns on email codes, and switching back to the app needs a confirmed key", async () => {
    const u = await makeUser("Method Switch");
    await setTwoFactorMethod(db, { userId: u.id, method: "email", ip: null });
    let [row] = await db.select().from(users).where(eq(users.id, u.id));
    expect(row.totpEnabled).toBe(true);
    expect(row.twoFactorMethod).toBe("email");
    await expect(setTwoFactorMethod(db, { userId: u.id, method: "totp", ip: null })).rejects.toThrow(/new set-up code/);
    await db.update(users).set({ pendingTotpSecret: "JBSWY3DPEHPK3PXP" }).where(eq(users.id, u.id));
    const r = await setTwoFactorMethod(db, { userId: u.id, method: "totp", ip: null });
    expect(r.switched).toBe(true);
    [row] = await db.select().from(users).where(eq(users.id, u.id));
    expect(row.twoFactorMethod).toBe("totp");
    expect(row.totpSecret).toBe("JBSWY3DPEHPK3PXP");
    expect(row.pendingTotpSecret).toBeNull();
  });
});

describe("Backup codes", () => {
  it("8 codes, each works once; new codes cancel the old", async () => {
    const u = await makeUser("Backup Codes");
    const codes = await newBackupCodes(db, u.id, null);
    expect(codes).toHaveLength(8);
    expect(codes.every(looksLikeBackupCode)).toBe(true);
    expect(looksLikeBackupCode("123456")).toBe(false);
    expect(await useBackupCode(db, u.id, codes[0].toLowerCase().replace("-", " "))).toBe(true);
    expect(await useBackupCode(db, u.id, codes[0])).toBe(false);
    expect(await backupCodesLeft(db, u.id)).toBe(7);
    await newBackupCodes(db, u.id, null);
    expect(await useBackupCode(db, u.id, codes[1])).toBe(false);
    expect(await backupCodesLeft(db, u.id)).toBe(8);
  });

  it("one person's code does not work for another", async () => {
    const a = await makeUser("Backup A");
    const b = await makeUser("Backup B");
    const codes = await newBackupCodes(db, a.id, null);
    expect(await useBackupCode(db, b.id, codes[0])).toBe(false);
  });
});

describe("Password reset for email-code users", () => {
  it("sends no reset link, only a note to ask the Super Admin", async () => {
    const u = await makeUser("Reset Email Method");
    await setTwoFactorMethod(db, { userId: u.id, method: "email", ip: null });
    const mail = await requestPasswordReset(db, { email: u.email, ip: "10.9.9.1", baseUrl: "https://portal.example" });
    expect(mail?.text).not.toContain("/login/reset?token=");
    expect(mail?.text).toMatch(/Ask the Super Admin/);
  });

  it("a link issued before the switch to email codes stops working", async () => {
    const u = await makeUser("Reset Before Switch");
    const mail = await requestPasswordReset(db, { email: u.email, ip: "10.9.9.2", baseUrl: "https://portal.example" });
    const token = new URL(mail!.text.match(/https:\S+/)![0]).searchParams.get("token")!;
    await setTwoFactorMethod(db, { userId: u.id, method: "email", ip: null });
    await expect(completePasswordReset(db, { token, next: "Harare#Sunset7", confirm: "Harare#Sunset7", ip: null })).rejects.toThrow(/Super Admin/);
  });

  it("authenticator users still reset by link", async () => {
    const u = await makeUser("Reset App Method");
    await db.update(users).set({ pendingTotpSecret: "JBSWY3DPEHPK3PXP" }).where(eq(users.id, u.id));
    await setTwoFactorMethod(db, { userId: u.id, method: "totp", ip: null });
    const mail = await requestPasswordReset(db, { email: u.email, ip: "10.9.9.3", baseUrl: "https://portal.example" });
    expect(mail?.text).toContain("/login/reset?token=");
  });
});
