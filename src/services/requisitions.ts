import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import type { DB, Executor } from "@/db";
import {
  attachments, categories, disbursements, incomeApplications, projects, receipts, requisitionLines, requisitions, supplierInvoices, supplierPayments, users,
} from "@/db/schema";
import { actingRole, can, requirePerm, type Ctx } from "@/lib/access";
import { audit } from "@/lib/audit";
import { parseIsoDate, todayIso } from "@/lib/dates";
import { assert, DomainError } from "@/lib/errors";
import { recordEvent } from "@/lib/events";
import { incomeHeld, post } from "@/lib/ledger";
import { formatMinor, lineTotal, parsePositiveAmount } from "@/lib/money";
import { nextNumber } from "@/lib/numbering";
import { notify } from "@/lib/notify";

export type RequisitionRow = typeof requisitions.$inferSelect;

/**
 * Flow (DECISIONS.md 28): requester → (Project Coordinator only: CTO review) → Finance Clerk check
 * (acknowledged, not approved) → Finance Officer approval → printed and signed on paper, including the
 * CEO → Finance Clerk uploads the signed copy → disbursement(s), possibly in parts.
 */
export const REQ_STATUS_LABEL: Record<string, string> = {
  draft: "Draft",
  cto_review: "Pending CTO review",
  clerk_check: "Pending Finance Clerk check",
  finance_review: "Pending Finance Officer approval",
  approved: "Approved: awaiting signatures and payment",
  part_disbursed: "Part disbursed",
  disbursed: "Disbursed",
  returned: "Returned for correction",
  rejected: "Rejected",
  cancelled: "Cancelled",
  // Earlier flow, kept so old records still read correctly.
  acquittal_pending: "Disbursed",
  closed: "Disbursed",
};

/** Statuses whose amounts are in the books. */
export const POSTED_STATUSES = ["part_disbursed", "disbursed", "acquittal_pending", "closed"];
export const OPEN_STATUSES = ["draft", "returned", "cto_review", "clerk_check", "finance_review", "approved", "part_disbursed"];

export type LineInput = { description: string; quantity: string; unitCost: string };

export type RequisitionInput = {
  projectId?: string | null;
  categoryId?: string | null;
  currency: string;
  urgency?: string;
  requiredBy?: string | null;
  justification?: string | null;
  payee: string;
  endSupplier?: string | null;
  paymentMethod: string;
  payeeBankDetails?: string | null;
  payFrom?: string;
  supplierInvoiceId?: string | null;
  parentRequisitionId?: string | null;
  lines: LineInput[];
};

function link(ctx: Ctx, id: string) {
  return `/j/${ctx.jv.code}/requisitions/${id}`;
}

export async function getRequisition(db: Executor, ctx: Ctx, id: string): Promise<RequisitionRow> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new DomainError("Requisition not found.");
  const [r] = await db.select().from(requisitions).where(and(eq(requisitions.id, id), eq(requisitions.jvId, ctx.jv.id)));
  if (!r) throw new DomainError("Requisition not found.");
  if (!can(ctx, "view_finance") && r.requesterId !== ctx.userId) throw new DomainError("Requisition not found.");
  return r;
}

async function validateRefs(db: Executor, ctx: Ctx, input: RequisitionInput) {
  assert(ctx.jv.currencies.includes(input.currency), "Choose one of this JV's currencies.");
  assert(["cash", "bank_transfer"].includes(input.paymentMethod), "Choose cash or bank transfer.");
  assert(["funding_partner", "jv_income"].includes(input.payFrom ?? "funding_partner"), "Choose who pays.");
  assert(input.payee?.trim(), "Payee is required.");
  if (input.paymentMethod === "bank_transfer") {
    assert(input.payeeBankDetails?.trim(), "Payee bank details are required for a bank transfer.");
  }
  if (input.projectId) {
    const [p] = await db.select().from(projects).where(and(eq(projects.id, input.projectId), eq(projects.jvId, ctx.jv.id)));
    assert(p, "Choose a project from the list.");
  }
  if (input.categoryId) {
    const [c] = await db.select().from(categories).where(and(eq(categories.id, input.categoryId), eq(categories.jvId, ctx.jv.id)));
    assert(c, "Choose a category from the list.");
  }
  if (input.supplierInvoiceId) {
    const [s] = await db.select().from(supplierInvoices).where(and(eq(supplierInvoices.id, input.supplierInvoiceId), eq(supplierInvoices.jvId, ctx.jv.id)));
    assert(s, "Choose a supplier invoice from the list.");
    assert(s.currency === input.currency, `The supplier invoice is in ${s.currency}; the requisition must use the same currency.`);
  }
  const lines = input.lines.filter((l) => l.description.trim() || l.unitCost.trim());
  assert(lines.length > 0, "Add at least one line item.");
  return lines.map((l, i) => {
    assert(l.description.trim(), `Line ${i + 1}: description is required.`);
    const unit = parsePositiveAmount(l.unitCost, `Line ${i + 1} unit cost`);
    const qty = (l.quantity || "1").trim();
    return { position: i + 1, description: l.description.trim(), quantity: qty, unitCost: unit, lineTotal: lineTotal(qty, unit) };
  });
}

async function setSupplierLink(db: Executor, requisitionId: string, supplierInvoiceId: string | null | undefined, amount: number) {
  await db.delete(supplierPayments).where(eq(supplierPayments.requisitionId, requisitionId));
  if (supplierInvoiceId) await db.insert(supplierPayments).values({ requisitionId, supplierInvoiceId, amount });
}

export async function createRequisition(db: DB, ctx: Ctx, input: RequisitionInput): Promise<RequisitionRow> {
  requirePerm(ctx, "create_requisition");
  const role = ctx.roles.includes("cto") ? "cto" : actingRole(ctx, "create_requisition");
  return db.transaction(async (tx) => {
    const lines = await validateRefs(tx, ctx, input);
    if (input.parentRequisitionId) await getRequisition(tx, ctx, input.parentRequisitionId);
    const total = lines.reduce((s, l) => s + l.lineTotal, 0);
    const number = await nextNumber(tx, ctx.jv, "REQ", todayIso());
    const [r] = await tx.insert(requisitions).values({
      jvId: ctx.jv.id, number, status: "draft", requesterId: ctx.userId, requesterRole: role,
      projectId: input.projectId || null, categoryId: input.categoryId || null, currency: input.currency,
      urgency: input.urgency === "urgent" ? "urgent" : "normal", requiredBy: input.requiredBy || null,
      justification: input.justification?.trim() || null, payee: input.payee.trim(), endSupplier: input.endSupplier?.trim() || null,
      paymentMethod: input.paymentMethod, payeeBankDetails: input.payeeBankDetails?.trim() || null,
      payFrom: input.payFrom ?? "funding_partner", total, parentRequisitionId: input.parentRequisitionId || null,
    }).returning();
    await tx.insert(requisitionLines).values(lines.map((l) => ({ ...l, requisitionId: r.id })));
    await setSupplierLink(tx, r.id, input.supplierInvoiceId, total);
    await recordEvent(tx, ctx, "requisition", r.id, "Created", role);
    await audit(tx, { actorId: ctx.userId, jvId: ctx.jv.id, action: "requisition.create", entityType: "requisition", entityId: r.id, after: r });
    return r;
  });
}

export async function updateDraft(db: DB, ctx: Ctx, id: string, input: RequisitionInput) {
  return db.transaction(async (tx) => {
    const r = await getRequisition(tx, ctx, id);
    assert(r.requesterId === ctx.userId, "Only the person who raised this requisition can edit it.");
    assert(["draft", "returned"].includes(r.status), "Only draft or returned requisitions can be edited.");
    const lines = await validateRefs(tx, ctx, input);
    const total = lines.reduce((s, l) => s + l.lineTotal, 0);
    const [u] = await tx.update(requisitions).set({
      projectId: input.projectId || null, categoryId: input.categoryId || null, currency: input.currency,
      urgency: input.urgency === "urgent" ? "urgent" : "normal", requiredBy: input.requiredBy || null,
      justification: input.justification?.trim() || null, payee: input.payee.trim(), endSupplier: input.endSupplier?.trim() || null,
      paymentMethod: input.paymentMethod, payeeBankDetails: input.payeeBankDetails?.trim() || null,
      payFrom: input.payFrom ?? r.payFrom, total, updatedAt: new Date(),
    }).where(eq(requisitions.id, id)).returning();
    await tx.delete(requisitionLines).where(eq(requisitionLines.requisitionId, id));
    await tx.insert(requisitionLines).values(lines.map((l) => ({ ...l, requisitionId: id })));
    await setSupplierLink(tx, id, input.supplierInvoiceId, total);
    await audit(tx, { actorId: ctx.userId, jvId: ctx.jv.id, action: "requisition.edit", entityType: "requisition", entityId: id, before: r, after: u });
    return u;
  });
}

export async function submitRequisition(db: DB, ctx: Ctx, id: string) {
  return db.transaction(async (tx) => {
    const r = await getRequisition(tx, ctx, id);
    assert(r.requesterId === ctx.userId, "Only the person who raised this requisition can submit it.");
    assert(["draft", "returned"].includes(r.status), "This requisition has already been submitted.");
    // Project Coordinator requisitions go to the CTO first; everything then goes to the Finance Clerk's check.
    const next = r.requesterRole === "project_coordinator" ? "cto_review" : "clerk_check";
    await tx.update(requisitions).set({ status: next, updatedAt: new Date() }).where(eq(requisitions.id, id));
    await recordEvent(tx, ctx, "requisition", id, r.status === "returned" ? "Resubmitted" : "Submitted", r.requesterRole);
    await notify(tx, ctx, {
      roles: next === "cto_review" ? ["cto"] : ["finance_clerk"],
      title: next === "cto_review" ? `${r.number} awaits your review` : `${r.number} awaits your check`,
      body: `${r.payee}: ${r.currency} ${formatMinor(r.total)}`,
      link: link(ctx, id),
    });
    await audit(tx, { actorId: ctx.userId, jvId: ctx.jv.id, action: "requisition.submit", entityType: "requisition", entityId: id, after: { status: next } });
  });
}

export async function cancelRequisition(db: DB, ctx: Ctx, id: string) {
  return db.transaction(async (tx) => {
    const r = await getRequisition(tx, ctx, id);
    assert(r.requesterId === ctx.userId, "Only the person who raised this requisition can cancel it.");
    assert(["draft", "returned", "cto_review", "clerk_check", "finance_review"].includes(r.status), "An approved requisition cannot be cancelled.");
    await tx.update(requisitions).set({ status: "cancelled", updatedAt: new Date() }).where(eq(requisitions.id, id));
    await recordEvent(tx, ctx, "requisition", id, "Cancelled", r.requesterRole);
    await audit(tx, { actorId: ctx.userId, jvId: ctx.jv.id, action: "requisition.cancel", entityType: "requisition", entityId: id });
  });
}

export type Decision = "approve" | "return" | "reject";

export async function ctoReview(db: DB, ctx: Ctx, id: string, decision: Decision, comment?: string) {
  requirePerm(ctx, "cto_review");
  return db.transaction(async (tx) => {
    const r = await getRequisition(tx, ctx, id);
    assert(r.status === "cto_review", "This requisition is not waiting for CTO review.");
    assert(r.requesterId !== ctx.userId, "You cannot review a requisition you raised.");
    if (decision !== "approve") assert(comment?.trim(), "Add a comment explaining what needs to change.");
    const next = decision === "approve" ? "clerk_check" : decision === "return" ? "returned" : "rejected";
    await tx.update(requisitions).set({ status: next, updatedAt: new Date() }).where(eq(requisitions.id, id));
    await recordEvent(tx, ctx, "requisition", id, decision === "approve" ? "Reviewed and forwarded to the Finance Clerk" : decision === "return" ? "Returned for correction" : "Rejected", "cto", comment);
    await notify(tx, ctx, { userIds: [r.requesterId], title: `${r.number}: ${REQ_STATUS_LABEL[next]}`, body: comment, link: link(ctx, id) });
    if (next === "clerk_check") {
      await notify(tx, ctx, { roles: ["finance_clerk"], title: `${r.number} awaits your check`, body: `${r.payee}: ${r.currency} ${formatMinor(r.total)}`, link: link(ctx, id) });
    }
    await audit(tx, { actorId: ctx.userId, jvId: ctx.jv.id, action: `requisition.cto_${decision}`, entityType: "requisition", entityId: id, after: { status: next, comment } });
  });
}

/** Finance Clerk checks the requisition (documents, payee, amounts) and acknowledges it, or returns it. Not an approval. */
export async function clerkCheck(db: DB, ctx: Ctx, id: string, decision: "acknowledge" | "return", comment?: string) {
  requirePerm(ctx, "clerk_check");
  return db.transaction(async (tx) => {
    const r = await getRequisition(tx, ctx, id);
    assert(r.status === "clerk_check", "This requisition is not waiting for the Finance Clerk's check.");
    assert(r.requesterId !== ctx.userId, "You cannot check a requisition you raised.");
    if (decision === "return") assert(comment?.trim(), "Add a comment explaining what needs to change.");
    const next = decision === "acknowledge" ? "finance_review" : "returned";
    await tx.update(requisitions).set({
      status: next, checkedById: decision === "acknowledge" ? ctx.userId : null, checkedAt: decision === "acknowledge" ? new Date() : null, updatedAt: new Date(),
    }).where(eq(requisitions.id, id));
    await recordEvent(tx, ctx, "requisition", id, decision === "acknowledge" ? "Checked and acknowledged; forwarded to the Finance Officer" : "Returned for correction", "finance_clerk", comment);
    if (next === "finance_review") {
      await notify(tx, ctx, { roles: ["finance_officer"], title: `${r.number} awaits your approval`, body: `${r.payee}: ${r.currency} ${formatMinor(r.total)}`, link: link(ctx, id) });
    } else {
      await notify(tx, ctx, { userIds: [r.requesterId], title: `${r.number}: returned for correction`, body: comment, link: link(ctx, id) });
    }
    await audit(tx, { actorId: ctx.userId, jvId: ctx.jv.id, action: `requisition.clerk_${decision}`, entityType: "requisition", entityId: id, after: { status: next, comment } });
  });
}

export async function financeReview(db: DB, ctx: Ctx, id: string, decision: Decision, opts: { comment?: string; payFrom?: string } = {}) {
  requirePerm(ctx, "finance_review");
  return db.transaction(async (tx) => {
    const r = await getRequisition(tx, ctx, id);
    assert(r.status === "finance_review", "This requisition is not waiting for finance approval.");
    assert(r.requesterId !== ctx.userId, "You cannot approve a requisition you raised.");
    if (decision !== "approve") assert(opts.comment?.trim(), "Add a comment explaining the decision.");
    const payFrom = opts.payFrom ?? r.payFrom;
    assert(["funding_partner", "jv_income"].includes(payFrom), "Choose who pays.");
    const next = decision === "approve" ? "approved" : decision === "return" ? "returned" : "rejected";
    await tx.update(requisitions).set({
      status: next, payFrom, approvedById: decision === "approve" ? ctx.userId : null, updatedAt: new Date(),
    }).where(eq(requisitions.id, id));
    const label = decision === "approve" ? `Approved (funding: ${payFrom === "jv_income" ? "JV Income" : "Loan"})` : decision === "return" ? "Returned for correction" : "Rejected";
    await recordEvent(tx, ctx, "requisition", id, label, "finance_officer", opts.comment);
    await notify(tx, ctx, { userIds: [r.requesterId], title: `${r.number}: ${REQ_STATUS_LABEL[next]}`, body: opts.comment, link: link(ctx, id) });
    if (next === "approved") {
      await notify(tx, ctx, { roles: ["finance_clerk"], title: `${r.number} approved: print for signatures`, body: `Print the requisition, get it signed (including the CEO), upload the signed copy, then record the payment. ${r.payee}: ${r.currency} ${formatMinor(r.total)}`, link: link(ctx, id) });
    } else if (r.checkedById) {
      await notify(tx, ctx, { userIds: [r.checkedById], title: `${r.number}: ${REQ_STATUS_LABEL[next]}`, body: opts.comment, link: link(ctx, id) });
    }
    await audit(tx, { actorId: ctx.userId, jvId: ctx.jv.id, action: `requisition.finance_${decision}`, entityType: "requisition", entityId: id, after: { status: next, payFrom, comment: opts.comment } });
  });
}

/** FIFO link of a JV-income-funded requisition to the receipts that funded it (informational). */
async function linkIncomeSources(tx: Executor, r: RequisitionRow, amount: number) {
  const rows = await tx.select({
    id: receipts.id,
    amount: receipts.amount,
    used: sql<string>`coalesce((select sum(${incomeApplications.amount}) from ${incomeApplications} where ${incomeApplications.receiptId} = ${receipts.id} and ${incomeApplications.active}), 0)`,
  }).from(receipts).where(and(eq(receipts.jvId, r.jvId), eq(receipts.currency, r.currency))).orderBy(asc(receipts.receivedDate), asc(receipts.createdAt));
  let left = amount;
  for (const rc of rows) {
    if (left <= 0) break;
    const avail = rc.amount - Number(rc.used);
    if (avail <= 0) continue;
    const take = Math.min(avail, left);
    await tx.insert(incomeApplications).values({ jvId: r.jvId, requisitionId: r.id, receiptId: rc.id, amount: take });
    left -= take;
  }
  if (left > 0) await tx.insert(incomeApplications).values({ jvId: r.jvId, requisitionId: r.id, receiptId: null, amount: left });
}

/** Ledger entries for one payment of `amount` on `date`. JV Income funding posts an offsetting entry. */
async function postPayment(tx: Executor, r: RequisitionRow, amount: number, date: string, actorId: string, changeRequestId?: string | null, historical = false) {
  const desc = historical ? (r.historicalDescription ?? r.payee) : `${r.payee}${r.endSupplier ? ` (for ${r.endSupplier})` : ""}`;
  await post(tx, {
    jvId: r.jvId, entryDate: date, currency: r.currency, type: historical ? "opening_balance" : "drawdown",
    loanDelta: amount, description: desc, reference: r.number, sourceType: "requisition", sourceId: r.id,
    createdById: actorId, changeRequestId,
  });
  if (r.payFrom === "jv_income") {
    const held = await incomeHeld(tx, r.jvId, r.currency);
    if (held < amount) {
      throw new DomainError(`Not enough JV Income held in ${r.currency}: ${formatMinor(held)} available, ${formatMinor(amount)} needed. Fund it from the Loan instead, or record the receipt first.`);
    }
    await post(tx, {
      jvId: r.jvId, entryDate: date, currency: r.currency, type: "income_applied_offset",
      loanDelta: -amount, incomeDelta: -amount, description: `JV Income applied to ${r.number}`, reference: r.number,
      sourceType: "requisition", sourceId: r.id, createdById: actorId, changeRequestId,
    });
    await linkIncomeSources(tx, r, amount);
  }
}

/**
 * Posts the ledger entries a requisition implies in its current state: one set per disbursement (or the
 * historical amount). Used when an authorised change request re-posts a requisition after reversing it.
 */
export async function postRequisitionEntries(tx: Executor, r: RequisitionRow, actorId: string, changeRequestId?: string | null) {
  await tx.update(incomeApplications).set({ active: false }).where(eq(incomeApplications.requisitionId, r.id));
  if (r.isHistorical) {
    await postPayment(tx, r, r.total, r.historicalDate!, actorId, changeRequestId, true);
    return;
  }
  const paid = await tx.select().from(disbursements).where(eq(disbursements.requisitionId, r.id)).orderBy(asc(disbursements.disbursedOn), asc(disbursements.createdAt));
  for (const d of paid) await postPayment(tx, r, d.amount, d.disbursedOn, actorId, changeRequestId);
}

export async function hasSignedCopy(db: Executor, r: RequisitionRow) {
  const [a] = await db.select({ id: attachments.id }).from(attachments)
    .where(and(eq(attachments.ownerType, "requisition"), eq(attachments.ownerId, r.id), eq(attachments.kind, "signed_copy"))).limit(1);
  return Boolean(a);
}

export async function listDisbursements(db: Executor, requisitionId: string) {
  return db.select({ d: disbursements, by: users.name }).from(disbursements).innerJoin(users, eq(users.id, disbursements.recordedById))
    .where(eq(disbursements.requisitionId, requisitionId)).orderBy(asc(disbursements.disbursedOn), asc(disbursements.createdAt));
}

/**
 * Finance Clerk records a payment and its value. Needs the signed copy (with the CEO's signature) on file.
 * A part payment leaves the balance pending; further payments can follow until it is paid in full.
 */
export async function disburse(db: DB, ctx: Ctx, id: string, input: { amount: string; method: string; date: string; reference?: string }) {
  requirePerm(ctx, "disburse");
  return db.transaction(async (tx) => {
    const r = await getRequisition(tx, ctx, id);
    assert(["approved", "part_disbursed"].includes(r.status), "Only approved requisitions can be disbursed.");
    assert(r.approvedById !== ctx.userId, "The person who approved this requisition cannot also disburse it.");
    assert(r.requesterId !== ctx.userId, "You cannot disburse a requisition you raised.");
    assert(await hasSignedCopy(tx, r), "Upload the signed copy (signed by all signatories, including the CEO) before recording the payment.");
    assert(["cash", "bank_transfer"].includes(input.method), "Choose cash or bank transfer.");
    const amount = parsePositiveAmount(input.amount, "Amount paid");
    const remaining = r.total - r.disbursedTotal;
    assert(amount <= remaining, `The amount paid cannot exceed the balance pending (${r.currency} ${formatMinor(remaining)}).`);
    const date = parseIsoDate(input.date, "Payment date");
    assert(date <= todayIso(), "Payment date cannot be in the future.");
    if (input.method === "bank_transfer") assert(input.reference?.trim(), "Enter the bank transfer reference.");
    await tx.insert(disbursements).values({ jvId: r.jvId, requisitionId: r.id, amount, disbursedOn: date, method: input.method, reference: input.reference?.trim() || null, recordedById: ctx.userId });
    const paid = r.disbursedTotal + amount;
    const full = paid >= r.total;
    const [u] = await tx.update(requisitions).set({
      status: full ? "disbursed" : "part_disbursed", disbursedTotal: paid, disbursedById: ctx.userId, disbursedAt: date,
      disbursementMethod: input.method, disbursementRef: input.reference?.trim() || null, updatedAt: new Date(),
    }).where(eq(requisitions.id, id)).returning();
    await postPayment(tx, u, amount, date, ctx.userId);
    const how = `${input.method === "cash" ? "cash" : "bank transfer"}${input.reference ? `, ref ${input.reference.trim()}` : ""}`;
    await recordEvent(tx, ctx, "requisition", id, full ? `Paid ${r.currency} ${formatMinor(amount)} (${how}); paid in full` : `Part payment ${r.currency} ${formatMinor(amount)} (${how}); ${formatMinor(r.total - paid)} pending`, "finance_clerk");
    await notify(tx, ctx, {
      userIds: [r.requesterId], roles: ["finance_officer"], title: full ? `${r.number} paid in full` : `${r.number} part paid`,
      body: `${r.currency} ${formatMinor(amount)} paid${full ? "" : `; ${formatMinor(r.total - paid)} still pending`}.`, link: link(ctx, id),
    });
    await audit(tx, { actorId: ctx.userId, jvId: ctx.jv.id, action: "requisition.disburse", entityType: "requisition", entityId: id, after: { amount, date, method: input.method, reference: input.reference, paid } });
    return u;
  });
}

/** Finance Officer closes the unpaid balance (or, if nothing was paid, the whole requisition), with a reason. */
export async function cancelRemainder(db: DB, ctx: Ctx, id: string, reason: string) {
  requirePerm(ctx, "finance_review");
  return db.transaction(async (tx) => {
    const r = await getRequisition(tx, ctx, id);
    assert(["approved", "part_disbursed"].includes(r.status), "Only an approved or part-paid requisition has a balance to cancel.");
    assert(reason?.trim(), "Give a reason for cancelling the balance.");
    const rest = r.total - r.disbursedTotal;
    const next = r.disbursedTotal > 0 ? "disbursed" : "cancelled";
    await tx.update(requisitions).set({ status: next, cancelledRemainder: rest, remainderReason: reason.trim(), updatedAt: new Date() }).where(eq(requisitions.id, id));
    await recordEvent(tx, ctx, "requisition", id, next === "cancelled" ? "Cancelled before payment" : `Unpaid balance ${r.currency} ${formatMinor(rest)} cancelled`, "finance_officer", reason);
    await notify(tx, ctx, { userIds: [r.requesterId], roles: ["finance_clerk"], title: `${r.number}: balance cancelled`, body: reason, link: link(ctx, id) });
    await audit(tx, { actorId: ctx.userId, jvId: ctx.jv.id, action: "requisition.cancel_remainder", entityType: "requisition", entityId: id, after: { rest, reason } });
  });
}

export async function listRequisitions(db: Executor, ctx: Ctx, filter: { status?: string; mine?: boolean } = {}) {
  const conds = [eq(requisitions.jvId, ctx.jv.id)];
  if (!can(ctx, "view_finance") || filter.mine) conds.push(eq(requisitions.requesterId, ctx.userId));
  if (filter.status === "open") conds.push(inArray(requisitions.status, OPEN_STATUSES));
  else if (filter.status === "historical") conds.push(eq(requisitions.isHistorical, true));
  else if (filter.status) conds.push(eq(requisitions.status, filter.status));
  return db.select({
    r: requisitions, requester: users.name, project: projects.name, category: categories.name,
  }).from(requisitions)
    .innerJoin(users, eq(users.id, requisitions.requesterId))
    .leftJoin(projects, eq(projects.id, requisitions.projectId))
    .leftJoin(categories, eq(categories.id, requisitions.categoryId))
    .where(and(...conds)).orderBy(desc(requisitions.createdAt)).limit(500);
}

export async function requisitionDetail(db: Executor, ctx: Ctx, id: string) {
  const r = await getRequisition(db, ctx, id);
  const lines = await db.select().from(requisitionLines).where(eq(requisitionLines.requisitionId, id)).orderBy(asc(requisitionLines.position));
  const [link] = await db.select({ si: supplierInvoices, amount: supplierPayments.amount }).from(supplierPayments)
    .innerJoin(supplierInvoices, eq(supplierInvoices.id, supplierPayments.supplierInvoiceId))
    .where(eq(supplierPayments.requisitionId, id));
  return { r, lines, supplierLink: link ?? null };
}
