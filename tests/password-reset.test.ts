import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { passwordResets, sessions, users } from "@/db/schema";
import { verifyPassword } from "@/lib/passwords";
import { completePasswordReset, requestPasswordReset, resetTokenValid } from "@/services/password-reset";
import { makeUser } from "./helpers";

const BASE = "https://portal.example";
const tokenOf = (text: string) => new URL(text.match(/https:\S+/)![0]).searchParams.get("token")!;
const NEW_PW = "Harare#Sunset7";

async function request(email: string, ip = `10.0.0.${Math.floor(Math.random() * 250)}`) {
  return requestPasswordReset(db, { email, ip, baseUrl: BASE });
}

describe("Forgotten password by email link", () => {
  it("emails a working link; the reset changes the password, clears the lockout and signs out everywhere", async () => {
    const u = await makeUser("Reset One");
    await db.update(users).set({ failedLogins: 5, lockedUntil: new Date(Date.now() + 600_000), mustChangePassword: true }).where(eq(users.id, u.id));
    await db.insert(sessions).values({ id: `s-${u.id}`, userId: u.id, expiresAt: new Date(Date.now() + 3600_000) });

    const mail = await request(u.email.toUpperCase());
    expect(mail?.to).toBe(u.email);
    expect(mail?.text).toContain(`${BASE}/login/reset?token=`);
    const token = tokenOf(mail!.text);
    expect(await resetTokenValid(db, token)).toBe(true);

    const done = await completePasswordReset(db, { token, next: NEW_PW, confirm: NEW_PW, ip: "10.1.1.1" });
    expect(done.subject).toMatch(/was changed/);
    const [after] = await db.select().from(users).where(eq(users.id, u.id));
    expect(await verifyPassword(after.passwordHash, NEW_PW)).toBe(true);
    expect(after.failedLogins).toBe(0);
    expect(after.lockedUntil).toBeNull();
    expect(after.mustChangePassword).toBe(false);
    expect(await db.select().from(sessions).where(eq(sessions.userId, u.id))).toHaveLength(0);
  });

  it("a link works only once", async () => {
    const u = await makeUser("Reset Twice");
    const token = tokenOf((await request(u.email))!.text);
    await completePasswordReset(db, { token, next: NEW_PW, confirm: NEW_PW, ip: null });
    await expect(completePasswordReset(db, { token, next: "Another#Pass26", confirm: "Another#Pass26", ip: null })).rejects.toThrow(/expired or was already used/);
    expect(await resetTokenValid(db, token)).toBe(false);
  });

  it("an expired link is refused", async () => {
    const u = await makeUser("Reset Expired");
    const token = tokenOf((await request(u.email))!.text);
    await db.update(passwordResets).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(passwordResets.userId, u.id));
    await expect(completePasswordReset(db, { token, next: NEW_PW, confirm: NEW_PW, ip: null })).rejects.toThrow(/expired/);
  });

  it("asking again cancels the earlier link", async () => {
    const u = await makeUser("Reset Again");
    const first = tokenOf((await request(u.email))!.text);
    const second = tokenOf((await request(u.email))!.text);
    expect(await resetTokenValid(db, first)).toBe(false);
    expect(await resetTokenValid(db, second)).toBe(true);
  });

  it("unknown and deactivated accounts get no email, and the caller cannot tell", async () => {
    expect(await request("nobody-here@test.local")).toBeNull();
    const u = await makeUser("Reset Inactive");
    await db.update(users).set({ active: false }).where(eq(users.id, u.id));
    expect(await request(u.email)).toBeNull();
  });

  it("limits links per account and requests per IP address", async () => {
    const u = await makeUser("Reset Limit");
    for (let i = 0; i < 3; i++) expect(await request(u.email)).not.toBeNull();
    expect(await request(u.email)).toBeNull();

    const ip = "10.9.9.9";
    const others = await Promise.all(Array.from({ length: 11 }, (_, i) => makeUser(`Ip Limit ${i}`)));
    const results = [];
    for (const o of others) results.push(await request(o.email, ip));
    expect(results.slice(0, 10).every(Boolean)).toBe(true);
    expect(results[10]).toBeNull();
  });

  it("keeps two-factor: a reset never turns off the authenticator", async () => {
    const u = await makeUser("Reset 2FA");
    await db.update(users).set({ totpSecret: "JBSWY3DPEHPK3PXP", totpEnabled: true }).where(eq(users.id, u.id));
    const token = tokenOf((await request(u.email))!.text);
    await completePasswordReset(db, { token, next: NEW_PW, confirm: NEW_PW, ip: null });
    const [after] = await db.select().from(users).where(eq(users.id, u.id));
    expect(after.totpEnabled).toBe(true);
    expect(after.totpSecret).toBe("JBSWY3DPEHPK3PXP");
  });

  it("enforces the password rules and matching confirmation", async () => {
    const u = await makeUser("Reset Policy");
    const token = tokenOf((await request(u.email))!.text);
    await expect(completePasswordReset(db, { token, next: "short1", confirm: "short1", ip: null })).rejects.toThrow(/at least 8 characters, a capital letter and a special character/);
    await expect(completePasswordReset(db, { token, next: "longenough1!", confirm: "longenough1!", ip: null })).rejects.toThrow(/needs a capital letter\./);
    await expect(completePasswordReset(db, { token, next: "Bullion2026!", confirm: "Bullion2026!", ip: null })).rejects.toThrow(/easily guessed/);
    await expect(completePasswordReset(db, { token, next: NEW_PW, confirm: "Different#2026", ip: null })).rejects.toThrow(/do not match/);
    expect(await resetTokenValid(db, token)).toBe(true);
  });
});
