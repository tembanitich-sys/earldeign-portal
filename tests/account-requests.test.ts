import { describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { memberships, users } from "@/db/schema";
import { approveRequest, cancelRequest, declineRequest, requestAccount, teamOf } from "@/services/account-requests";
import { makeUser, world } from "./helpers";

const uniq = () => `p${Date.now()}${Math.floor(Math.random() * 1e6)}@example.com`;

describe("Account requests", () => {
  it("FO asks for a clerk; nothing exists until the Super Admin approves", async () => {
    const w = await world();
    const email = uniq();
    const r = await requestAccount(db, w.fo, { name: "New Clerk", email, ip: null });
    expect(r.role).toBe("finance_clerk");
    expect((await db.select().from(users).where(eq(users.email, email))).length).toBe(0);
    const out = await approveRequest(db, w.admin, r.id);
    expect(out.newAccount).toBe(true);
    expect(out.mail.text).toContain("Temporary password");
    const [u] = await db.select().from(users).where(eq(users.email, email));
    const [m] = await db.select().from(memberships).where(and(eq(memberships.userId, u.id), eq(memberships.jvId, w.jv.id)));
    expect(m.role).toBe("finance_clerk");
    expect(u.mustChangePassword).toBe(true);
    await expect(approveRequest(db, w.admin, r.id)).rejects.toThrow(/already been decided/);
  });

  it("CTO asks for a coordinator; other roles cannot ask", async () => {
    const w = await world();
    expect((await requestAccount(db, w.cto, { name: "New PC", email: uniq(), ip: null })).role).toBe("project_coordinator");
    await expect(requestAccount(db, w.pc, { name: "X", email: uniq(), ip: null })).rejects.toThrow(/cannot request/);
    await expect(requestAccount(db, w.fc, { name: "X", email: uniq(), ip: null })).rejects.toThrow(/cannot request/);
  });

  it("only the Super Admin approves or declines; declining needs a reason", async () => {
    const w = await world();
    const r = await requestAccount(db, w.fo, { name: "Clerk", email: uniq(), ip: null });
    await expect(approveRequest(db, { userId: w.fo.userId, isSuperAdmin: false }, r.id)).rejects.toThrow(/Only the Super Admin/);
    await expect(declineRequest(db, w.admin, r.id, " ")).rejects.toThrow(/reason/);
    await declineRequest(db, w.admin, r.id, "Use the existing clerk");
    const t = await teamOf(db, w.fo);
    expect(t!.requests[0].status).toBe("declined");
  });

  it("no duplicate pending requests; a person already in the JV is refused; requester can cancel", async () => {
    const w = await world();
    const email = uniq();
    const r = await requestAccount(db, w.fo, { name: "Clerk", email, ip: null });
    await expect(requestAccount(db, w.fo, { name: "Clerk", email: email.toUpperCase(), ip: null })).rejects.toThrow(/already a request/);
    await cancelRequest(db, w.fo, r.id, null);
    const [fcUser] = await db.select().from(users).where(eq(users.id, w.fc.userId));
    await expect(requestAccount(db, w.fo, { name: "Again", email: fcUser.email, ip: null })).rejects.toThrow(/already has a role/);
  });

  it("an existing account (in another JV) gets the role added, no new password", async () => {
    const w = await world();
    const other = await makeUser("Elsewhere");
    const r = await requestAccount(db, w.cto, { name: other.name, email: other.email, ip: null });
    const out = await approveRequest(db, w.admin, r.id);
    expect(out.newAccount).toBe(false);
    expect(out.mail.text).not.toContain("Temporary password");
    const [m] = await db.select().from(memberships).where(and(eq(memberships.userId, other.id), eq(memberships.jvId, w.jv.id)));
    expect(m.role).toBe("project_coordinator");
  });
});
