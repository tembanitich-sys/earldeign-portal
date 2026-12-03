/**
 * First-run seed. Safe to run more than once: existing records are left alone.
 * Creates the Super Admin, the Bullion Technologies JV and the CTO account with the CTO role.
 */
import "./env";
import { sql, eq } from "drizzle-orm";
import { db } from "../src/db";
import { jvs, memberships, users } from "../src/db/schema";
import { createJv } from "../src/services/admin";
import { hashPassword, temporaryPassword } from "../src/lib/passwords";
import { audit } from "../src/lib/audit";
import fs from "node:fs";
import path from "node:path";

// The Super Admin first signed in with this address; it moved to the official Earldeign mailbox.
const LEGACY_SUPER_ADMIN_EMAIL = "tembanitich@outlook.com";

async function ensureUser(email: string, name: string, title: string, superAdmin: boolean) {
  const [u] = await db.select().from(users).where(sql`lower(${users.email}) = ${email.toLowerCase()}`);
  if (u) { console.log(`exists  ${email}`); return u; }
  const fromEnv = Boolean(process.env.SEED_INITIAL_PASSWORD);
  const pw = process.env.SEED_INITIAL_PASSWORD || temporaryPassword();
  const [n] = await db.insert(users).values({ email: email.toLowerCase(), name, title, passwordHash: await hashPassword(pw), isSuperAdmin: superAdmin, mustChangePassword: true }).returning();
  // Never echo a password that came from the environment: build logs are visible to anyone with project access.
  console.log(fromEnv ? `created ${email}  (temporary password from SEED_INITIAL_PASSWORD; must be changed at first sign-in)` : `created ${email}  temporary password: ${pw}  (must be changed at first sign-in)`);
  return n;
}

/**
 * If the Super Admin still has the old address and nobody has the new one yet, rename that account
 * (password and two-factor are kept) instead of creating a second Super Admin.
 */
async function moveSuperAdminEmail(to: string) {
  const target = to.toLowerCase();
  if (target === LEGACY_SUPER_ADMIN_EMAIL) return;
  const [taken] = await db.select().from(users).where(sql`lower(${users.email}) = ${target}`);
  if (taken) return;
  const [old] = await db.select().from(users).where(sql`lower(${users.email}) = ${LEGACY_SUPER_ADMIN_EMAIL}`);
  if (!old || !old.isSuperAdmin) return;
  await db.transaction(async (tx) => {
    await tx.update(users).set({ email: target }).where(eq(users.id, old.id));
    await audit(tx, { actorId: null, action: "user.email_changed", entityType: "user", entityId: old.id,
      before: { email: old.email }, after: { email: target, by: "seed: Super Admin moved to official mailbox" } });
  });
  console.log(`moved Super Admin ${old.email} -> ${target} (password and two-factor kept)`);
}

/** Same storage as src/lib/storage.ts (which is server-only). Never fails the build: logs and skips. */
async function putFile(key: string, data: Buffer, mime: string): Promise<string | null> {
  try {
    if (process.env.STORAGE_DRIVER === "blob") {
      const { put } = await import("@vercel/blob");
      return (await put(key, data, { access: "private", contentType: mime, addRandomSuffix: true })).pathname;
    }
    const full = path.resolve(process.env.STORAGE_DIR ?? "./storage", key);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, data);
    return key;
  } catch (e) {
    console.warn(`skipped logo upload: ${(e as Error).message}`);
    return null;
  }
}

async function main() {
  const saEmail = process.env.SEED_SUPER_ADMIN_EMAIL ?? "tich@earldeign.com";
  await moveSuperAdminEmail(saEmail);
  const sa = await ensureUser(saEmail, "Tich Tembani (Super Admin)", "Super Admin", true);
  const cto = await ensureUser(process.env.SEED_CTO_EMAIL ?? "tich@bulliongroup.co.zw", "Tich Tembani", "CTO", false);
  let [jv] = await db.select().from(jvs).where(eq(jvs.code, "bullion"));
  if (!jv) {
    jv = await createJv(db, { userId: sa.id, isSuperAdmin: true }, {
      code: "bullion", shortCode: "BT", name: "Bullion Technologies JV",
      companyName: "Bullion Technologies Private Limited",
      companyAddress: "153 Sam Nujoma Street Extension, Belgravia, Harare, Zimbabwe",
      fundingPartner: "Bullion Technologies", currencies: ["USD", "ZAR", "ZWG"], vatRatePercent: "0",
      acquittalDays: "14",
    }, { projects: ["InstaTickets", "TrackStar / BusRep", "NMTAS", "NITS", "RoadPort", "General"] });
    console.log("created JV bullion (Bullion Technologies JV). Set the VAT rate, VAT/BP/TIN and tax clearance in the Super Admin console.");
  } else console.log("exists  JV bullion");
  // Bullion Technologies logo (assets/brand). Only set when the JV has none, so a logo the
  // Super Admin uploads later is never overwritten.
  if (!jv.logoKey) {
    const data = fs.readFileSync(path.join(__dirname, "../assets/brand/bullion-technologies.png"));
    const key = await putFile(`${jv.id}/logo-bullion-technologies.png`, data, "image/png");
    if (key) {
    await db.update(jvs).set({ logoKey: key, logoMime: "image/png" }).where(eq(jvs.id, jv.id));
    await audit(db, { actorId: sa.id, jvId: jv.id, action: "jv.logo_set", entityType: "jv", entityId: jv.id, after: { filename: "bullion-technologies.png", size: data.length, by: "seed" }, ip: null });
    console.log("set     Bullion Technologies logo");
    }
  } else console.log("exists  JV logo");
  await db.insert(memberships).values({ userId: cto.id, jvId: jv.id, role: "cto" }).onConflictDoNothing();
  console.log("CTO role on Bullion JV: ok");
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
