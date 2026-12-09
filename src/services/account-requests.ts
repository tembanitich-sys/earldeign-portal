/**
 * Account requests (DECISIONS.md 26). The Finance Officer asks for Finance Clerks and the CTO for
 * Project Coordinators in their own JV. Nothing is created until the Super Admin approves, so nobody
 * can make a second login for themselves and both approve and pay. On approval the person gets the
 * welcome email (or, if they already have an account, the role is added and they are told).
 */
import { and, desc, eq, sql } from "drizzle-orm";
import type { DB, Executor } from "@/db";
import { accountRequests, jvs, memberships, notifications, users, type Role } from "@/db/schema";
import type { Ctx } from "@/lib/access";
import { ROLE_LABEL } from "@/lib/access";
import { audit } from "@/lib/audit";
import { assert, DomainError } from "@/lib/errors";
import * as A from "./admin";

/** Who may ask for which role. */
export const MANAGED_ROLE: Partial<Record<Role, Role>> = { finance_officer: "finance_clerk", cto: "project_coordinator" };

export function managedRoleOf(ctx: Ctx): { role: Role; asRole: Role } | null {
  for (const r of ctx.roles) { const m = MANAGED_ROLE[r]; if (m) return { role: m, asRole: r }; }
  return null;
}

export type RequestMail = { to: string; subject: string; text: string };

export async function requestAccount(db: DB, ctx: Ctx, input: { name: string; email: string; phone?: string; ip: string | null }) {
  const m = managedRoleOf(ctx);
  if (!m) throw new DomainError("Your role cannot request accounts.");
  const email = input.email.trim().toLowerCase();
  assert(/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email), "Enter a valid email address.");
  assert(input.name?.trim(), "Enter the person's name.");
  const phone = A.phoneOf(input.phone);
  return db.transaction(async (tx) => {
    const [existing] = await tx.select({ id: users.id, isSuperAdmin: users.isSuperAdmin }).from(users).where(sql`lower(${users.email}) = ${email}`);
    if (existing) {
      assert(!existing.isSuperAdmin, "That email belongs to a Super Admin account, which cannot hold a JV role.");
      const [has] = await tx.select().from(memberships).where(and(eq(memberships.userId, existing.id), eq(memberships.jvId, ctx.jv.id)));
      assert(!has, `That person already has a role in ${ctx.jv.name} (${has ? ROLE_LABEL[has.role] : ""}). One person, one role per JV.`);
    }
    const [pending] = await tx.select().from(accountRequests).where(and(eq(accountRequests.jvId, ctx.jv.id), sql`lower(${accountRequests.email}) = ${email}`, eq(accountRequests.status, "pending")));
    assert(!pending, "There is already a request waiting for this email address.");
    const [r] = await tx.insert(accountRequests).values({
      jvId: ctx.jv.id, role: m.role, name: input.name.trim(), email, phone, requestedById: ctx.userId, requestedRole: m.asRole,
    }).returning();
    await audit(tx, { actorId: ctx.userId, jvId: ctx.jv.id, action: "account_request.create", entityType: "account_request", entityId: r.id, after: { name: r.name, email, role: m.role, existingUser: Boolean(existing) }, ip: input.ip });
    // Tell every active Super Admin (email via the notifications queue).
    const admins = await tx.select({ id: users.id }).from(users).where(and(eq(users.isSuperAdmin, true), eq(users.active, true)));
    if (admins.length) await tx.insert(notifications).values(admins.map((a) => ({
      userId: a.id, jvId: ctx.jv.id, title: `Account request: ${ROLE_LABEL[m.role]} for ${ctx.jv.name}`,
      body: `${ctx.userName} (${ROLE_LABEL[m.asRole]}) asks for an account for ${r.name} (${email}) as ${ROLE_LABEL[m.role]}. Approve or decline it in the Super Admin console.`,
      link: "/admin/requests",
    })));
    return r;
  });
}

export async function cancelRequest(db: DB, ctx: Ctx, id: string, ip: string | null) {
  const [r] = await db.update(accountRequests).set({ status: "cancelled", decidedById: ctx.userId, decidedAt: new Date() })
    .where(and(eq(accountRequests.id, id), eq(accountRequests.jvId, ctx.jv.id), eq(accountRequests.requestedById, ctx.userId), eq(accountRequests.status, "pending"))).returning();
  assert(r, "This request can no longer be cancelled.");
  await audit(db, { actorId: ctx.userId, jvId: ctx.jv.id, action: "account_request.cancel", entityType: "account_request", entityId: id, ip });
}

/** The team page: members with the managed role, and requests. */
export async function teamOf(db: Executor, ctx: Ctx) {
  const m = managedRoleOf(ctx);
  if (!m) return null;
  const members = await db.select({ id: users.id, name: users.name, email: users.email, active: users.active })
    .from(memberships).innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.jvId, ctx.jv.id), eq(memberships.role, m.role))).orderBy(users.name);
  const requests = await db.select().from(accountRequests)
    .where(and(eq(accountRequests.jvId, ctx.jv.id), eq(accountRequests.role, m.role))).orderBy(desc(accountRequests.createdAt)).limit(50);
  return { role: m.role, members, requests };
}

export async function listForAdmin(db: Executor) {
  return db.select({ r: accountRequests, jvName: jvs.name, jvCode: jvs.code, requester: users.name })
    .from(accountRequests).innerJoin(jvs, eq(jvs.id, accountRequests.jvId)).innerJoin(users, eq(users.id, accountRequests.requestedById))
    .orderBy(sql`case when ${accountRequests.status} = 'pending' then 0 else 1 end`, desc(accountRequests.createdAt)).limit(100);
}

export async function pendingCount(db: Executor) {
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(accountRequests).where(eq(accountRequests.status, "pending"));
  return n;
}

/**
 * Approve: creates the account (or adds the role to an existing one) and returns the email for the
 * person: the welcome email with a temporary password for a new account, or a note for an existing one.
 */
export async function approveRequest(db: DB, a: A.AdminCtx, id: string): Promise<{ mail: RequestMail; newAccount: boolean; temporaryPassword?: string; email: string }> {
  if (!a.isSuperAdmin) throw new DomainError("Only the Super Admin can approve account requests.");
  const [r] = await db.update(accountRequests).set({ status: "approved", decidedById: a.userId, decidedAt: new Date() })
    .where(and(eq(accountRequests.id, id), eq(accountRequests.status, "pending"))).returning();
  assert(r, "This request has already been decided or cancelled.");
  const [jv] = await db.select().from(jvs).where(eq(jvs.id, r.jvId));
  try {
    const [existing] = await db.select().from(users).where(sql`lower(${users.email}) = ${r.email}`);
    let userId: string; let temporaryPassword: string | undefined;
    if (existing) userId = existing.id;
    else {
      const c = await A.createUser(db, a, { email: r.email, name: r.name, phone: r.phone ?? undefined });
      userId = c.user.id; temporaryPassword = c.temporaryPassword;
    }
    await A.setRole(db, a, userId, r.jvId, r.role);
    await db.update(accountRequests).set({ userId }).where(eq(accountRequests.id, id));
    await audit(db, { actorId: a.userId, jvId: r.jvId, action: "account_request.approve", entityType: "account_request", entityId: id, after: { userId, role: r.role, newAccount: !existing }, ip: a.ip });
    await db.insert(notifications).values({ userId: r.requestedById, jvId: r.jvId, title: `Account approved: ${r.name}`, body: `${r.name} (${r.email}) now has the ${ROLE_LABEL[r.role]} role in ${jv.name}${existing ? "" : " and has been emailed a temporary password"}.`, link: `/j/${jv.code}/team` });
    const { welcomeMail } = await import("@/lib/welcome");
    const mail = existing
      ? { to: existing.email, subject: `You now have access to ${jv.name}`, text: [`Hello ${existing.name},`, "", `You have been given the ${ROLE_LABEL[r.role]} role in ${jv.name} on the Earldeign portal. Sign in with your existing password.`, "", "Earldeign Investments (Pvt) Ltd"].join("\n") }
      : welcomeMail({ name: r.name, email: r.email, temporaryPassword: temporaryPassword!, superAdmin: false, roles: [{ jvName: jv.name, jvCode: jv.code, role: r.role }] });
    return { mail, newAccount: !existing, temporaryPassword, email: r.email };
  } catch (e) {
    // Put the request back so it can be fixed and approved again.
    await db.update(accountRequests).set({ status: "pending", decidedById: null, decidedAt: null }).where(eq(accountRequests.id, id));
    throw e;
  }
}

export async function declineRequest(db: DB, a: A.AdminCtx, id: string, note: string) {
  if (!a.isSuperAdmin) throw new DomainError("Only the Super Admin can decline account requests.");
  assert(note.trim(), "Give a reason, so the requester knows why.");
  const [r] = await db.update(accountRequests).set({ status: "declined", decidedById: a.userId, decidedAt: new Date(), decisionNote: note.trim() })
    .where(and(eq(accountRequests.id, id), eq(accountRequests.status, "pending"))).returning();
  assert(r, "This request has already been decided or cancelled.");
  const [jv] = await db.select().from(jvs).where(eq(jvs.id, r.jvId));
  await audit(db, { actorId: a.userId, jvId: r.jvId, action: "account_request.decline", entityType: "account_request", entityId: id, after: { note: r.decisionNote }, ip: a.ip });
  await db.insert(notifications).values({ userId: r.requestedById, jvId: r.jvId, title: `Account request declined: ${r.name}`, body: `Reason: ${r.decisionNote}`, link: `/j/${jv.code}/team` });
}
