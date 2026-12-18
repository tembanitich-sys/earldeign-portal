/**
 * Historical capture (DECISIONS.md 29, 31). The Finance Clerk, who keeps the paper files, captures past
 * payments one at a time (invoices and receipts go through the normal screens, backdated). Each entry waits for the CTO, who checks it against the
 * records and confirms it, or returns it with a note. Only a confirmed entry becomes a real requisition,
 * invoice or receipt and moves the loan, income and debtors. Part payments are separate receipts.
 */
import { and, asc, desc, eq } from "drizzle-orm";
import type { DB, Executor } from "@/db";
import { attachments, categories, clients, disbursements, historicalEntries, projects, requisitionLines, requisitions, users } from "@/db/schema";
import { can, requirePerm, type Ctx } from "@/lib/access";
import { audit } from "@/lib/audit";
import { parseIsoDate, todayIso } from "@/lib/dates";
import { assert, DomainError } from "@/lib/errors";
import { recordEvent } from "@/lib/events";
import { formatMinor, parsePositiveAmount } from "@/lib/money";
import { nextNumber } from "@/lib/numbering";
import { notify } from "@/lib/notify";
import * as I from "./income";
import { postRequisitionEntries } from "./requisitions";

export type Kind = "payment" | "invoice" | "receipt";
export const KIND_LABEL: Record<Kind, string> = { payment: "Payment (expense)", invoice: "Invoice issued", receipt: "Receipt (payment received)" };
export const STATUS_LABEL: Record<string, string> = { pending: "Waiting for CTO", returned: "Returned to Finance Clerk", confirmed: "Confirmed", withdrawn: "Withdrawn" };

export type PaymentPayload = {
  date: string; payee: string; endSupplier?: string; projectId?: string; categoryId?: string; currency: string; amount: string;
  payFrom: "funding_partner" | "jv_income"; method: string; reference?: string; description: string;
};
export type InvoicePayload = {
  clientId: string; originalNumber: string; fiscalNumber: string; issueDate: string; dueDate?: string; currency: string;
  description: string; amount: string; vat: "standard" | "zero"; projectId?: string;
};
export type ReceiptPayload = {
  clientId: string; date: string; currency: string; amount: string; method: string; reference?: string;
  allocations: { invoiceId: string; amount: string }[];
};
type Payload = PaymentPayload | InvoicePayload | ReceiptPayload;

/** Validates what the Finance Clerk typed and returns the summary line, currency, amount and date. */
async function check(db: Executor, ctx: Ctx, kind: Kind, p: Payload) {
  const inJv = (c: string) => assert(ctx.jv.currencies.includes(c), "Choose one of this JV's currencies.");
  if (kind === "payment") {
    const x = p as PaymentPayload;
    const date = parseIsoDate(x.date, "Date paid");
    assert(date <= todayIso(), "The date cannot be in the future.");
    assert(x.payee?.trim(), "Enter who was paid.");
    assert(x.description?.trim(), "Describe what the payment was for.");
    inJv(x.currency);
    const amount = parsePositiveAmount(x.amount, "Amount");
    assert(["funding_partner", "jv_income"].includes(x.payFrom), "Choose Loan or JV Income.");
    assert(["cash", "bank_transfer"].includes(x.method), "Choose cash or bank transfer.");
    if (x.projectId) assert((await db.select().from(projects).where(and(eq(projects.id, x.projectId), eq(projects.jvId, ctx.jv.id)))).length, "Choose a project from the list.");
    if (x.categoryId) assert((await db.select().from(categories).where(and(eq(categories.id, x.categoryId), eq(categories.jvId, ctx.jv.id)))).length, "Choose a category from the list.");
    return { summary: `${x.payee.trim()}: ${x.description.trim()}`, currency: x.currency, amount, date };
  }
  if (kind === "invoice") {
    const x = p as InvoicePayload;
    const c = await I.getClient(db, ctx, x.clientId);
    assert(x.originalNumber?.trim(), "Enter the invoice number from the original invoice.");
    assert(x.fiscalNumber?.trim(), "Enter the fiscal invoice number.");
    const date = parseIsoDate(x.issueDate, "Invoice date");
    assert(date <= todayIso(), "The date cannot be in the future.");
    if (x.dueDate) assert(parseIsoDate(x.dueDate, "Due date") >= date, "Due date cannot be before the invoice date.");
    inJv(x.currency);
    assert(x.description?.trim(), "Describe what was invoiced.");
    const net = parsePositiveAmount(x.amount, "Amount before VAT");
    const vat = x.vat === "standard" ? Math.round((net * ctx.jv.vatRateBp) / 10000) : 0;
    return { summary: `${c.name}: invoice ${x.originalNumber.trim()}`, currency: x.currency, amount: net + vat, date };
  }
  const x = p as ReceiptPayload;
  const c = await I.getClient(db, ctx, x.clientId);
  const date = parseIsoDate(x.date, "Date received");
  assert(date <= todayIso(), "The date cannot be in the future.");
  inJv(x.currency);
  const amount = parsePositiveAmount(x.amount, "Amount received");
  assert(Object.keys(I.RECEIPT_METHODS).includes(x.method), "Choose how the money was received.");
  let alloc = 0;
  for (const a of x.allocations) {
    if (!a.invoiceId || !a.amount?.trim()) continue;
    const inv = await I.getInvoice(db, { ...ctx, roles: [...ctx.roles, "finance_officer"] }, a.invoiceId);
    assert(inv.clientId === x.clientId, `${inv.number} belongs to a different client.`);
    assert(inv.currency === x.currency, `${inv.number} is in ${inv.currency}; this receipt is in ${x.currency}.`);
    alloc += parsePositiveAmount(a.amount, "Allocation");
  }
  assert(alloc <= amount, "The amounts applied to invoices cannot be more than the amount received.");
  return { summary: `${c.name}: received${x.reference?.trim() ? ` (${x.reference.trim()})` : ""}`, currency: x.currency, amount, date };
}

export async function getEntry(db: Executor, ctx: Ctx, id: string) {
  requirePerm(ctx, "view_finance");
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new DomainError("Entry not found.");
  const [e] = await db.select().from(historicalEntries).where(and(eq(historicalEntries.id, id), eq(historicalEntries.jvId, ctx.jv.id)));
  if (!e) throw new DomainError("Entry not found.");
  return e;
}

export async function captureEntry(db: DB, ctx: Ctx, kind: Kind, payload: Payload, id?: string) {
  requirePerm(ctx, "capture_history");
  // Since 18 Dec 2026 only past payments are captured here; past invoices and receipts go through the
  // normal Invoices and Receipts screens, backdated (DECISIONS.md 31). Earlier entries still read and confirm.
  assert(kind === "payment" || Boolean(id), "Past invoices are entered under Invoices, and past receipts under Receipts.");
  return db.transaction(async (tx) => {
    const c = await check(tx, ctx, kind, payload);
    let e;
    if (id) {
      const old = await getEntry(tx, ctx, id);
      assert(["pending", "returned"].includes(old.status), "Only entries waiting for the CTO or returned to you can be edited.");
      assert(old.capturedById === ctx.userId, "Only the person who captured this entry can edit it.");
      [e] = await tx.update(historicalEntries).set({ payload, summary: c.summary, currency: c.currency, amount: c.amount, entryDate: c.date, status: "pending", updatedAt: new Date() })
        .where(eq(historicalEntries.id, id)).returning();
    } else {
      [e] = await tx.insert(historicalEntries).values({ jvId: ctx.jv.id, kind, payload, summary: c.summary, currency: c.currency, amount: c.amount, entryDate: c.date, capturedById: ctx.userId }).returning();
    }
    await notify(tx, ctx, { roles: ["cto"], sms: false, title: `Historical ${kind} to verify: ${c.currency} ${formatMinor(c.amount)}`, body: c.summary, link: `/j/${ctx.jv.code}/history/${e.id}` });
    await audit(tx, { actorId: ctx.userId, jvId: ctx.jv.id, action: id ? "history.edit" : "history.capture", entityType: "historical_entry", entityId: e.id, after: { kind, payload } });
    return e;
  });
}

export async function withdrawEntry(db: DB, ctx: Ctx, id: string) {
  requirePerm(ctx, "capture_history");
  const e = await getEntry(db, ctx, id);
  assert(["pending", "returned"].includes(e.status) && e.capturedById === ctx.userId, "This entry can no longer be withdrawn.");
  await db.update(historicalEntries).set({ status: "withdrawn", updatedAt: new Date() }).where(eq(historicalEntries.id, id));
  await audit(db, { actorId: ctx.userId, jvId: ctx.jv.id, action: "history.withdraw", entityType: "historical_entry", entityId: id });
}

export async function returnEntry(db: DB, ctx: Ctx, id: string, note: string) {
  requirePerm(ctx, "verify_history");
  assert(note?.trim(), "Say what needs correcting.");
  const e = await getEntry(db, ctx, id);
  assert(e.status === "pending", "This entry is not waiting for you.");
  await db.update(historicalEntries).set({ status: "returned", reviewNote: note.trim(), reviewedById: ctx.userId, reviewedAt: new Date(), updatedAt: new Date() }).where(eq(historicalEntries.id, id));
  await notify(db, ctx, { userIds: [e.capturedById], sms: false, title: `Historical entry returned: ${e.summary}`, body: note.trim(), link: `/j/${ctx.jv.code}/history/${id}` });
  await audit(db, { actorId: ctx.userId, jvId: ctx.jv.id, action: "history.return", entityType: "historical_entry", entityId: id, after: { note } });
}

/**
 * CTO confirms: the entry becomes a real record, dated as on the original documents, and posts to the books.
 * The service calls below run with finance permissions for this one step; the audit log records the CTO.
 */
export async function confirmEntry(db: DB, ctx: Ctx, id: string) {
  requirePerm(ctx, "verify_history");
  return db.transaction(async (tx) => {
    const e = await getEntry(tx, ctx, id);
    assert(e.status === "pending", "This entry is not waiting for confirmation.");
    assert(e.capturedById !== ctx.userId, "You cannot confirm an entry you captured.");
    const as: Ctx = { ...ctx, roles: [...new Set([...ctx.roles, "finance_officer", "finance_clerk"] as const)] };
    const txDb = tx as unknown as DB;
    const [clerk] = await tx.select({ name: users.name }).from(users).where(eq(users.id, e.capturedById));
    const note = `Captured from records by ${clerk?.name ?? "the Finance Clerk"}; confirmed by ${ctx.userName} (CTO)`;
    let resultType: string; let resultId: string;
    if (e.kind === "payment") {
      const x = e.payload as PaymentPayload;
      const amount = parsePositiveAmount(x.amount);
      const number = await nextNumber(tx, ctx.jv, "REQ", x.date);
      const [r] = await tx.insert(requisitions).values({
        jvId: ctx.jv.id, number, status: "disbursed", requesterId: e.capturedById, requesterRole: "finance_clerk",
        projectId: x.projectId || null, categoryId: x.categoryId || null, currency: x.currency, payee: x.payee.trim(), endSupplier: x.endSupplier?.trim() || null,
        paymentMethod: x.method, payFrom: x.payFrom, total: amount, disbursedTotal: amount, isHistorical: true, historicalDate: x.date,
        historicalDescription: x.description.trim(), disbursedAt: x.date, disbursementMethod: x.method, disbursementRef: x.reference?.trim() || null,
        approvedById: ctx.userId, checkedById: e.capturedById,
      }).returning();
      await tx.insert(requisitionLines).values({ requisitionId: r.id, position: 1, description: x.description.trim(), quantity: "1", unitCost: amount, lineTotal: amount });
      await tx.insert(disbursements).values({ jvId: ctx.jv.id, requisitionId: r.id, amount, disbursedOn: x.date, method: x.method, reference: x.reference?.trim() || null, recordedById: e.capturedById });
      await postRequisitionEntries(tx, r, ctx.userId);
      await recordEvent(tx, ctx, "requisition", r.id, `Historical payment. ${note}`, "cto");
      resultType = "requisition"; resultId = r.id;
    } else if (e.kind === "invoice") {
      const x = e.payload as InvoicePayload;
      const inv = await I.createInvoice(txDb, as, {
        clientId: x.clientId, projectId: x.projectId || null, currency: x.currency, issueDate: x.issueDate, dueDate: x.dueDate || null,
        notes: `Original invoice no. ${x.originalNumber.trim()}. ${note}.`,
        lines: [{ description: x.description, quantity: "1", unitPrice: x.amount, vatRateBp: x.vat === "standard" ? ctx.jv.vatRateBp : 0 }],
      });
      await I.issueInvoice(txDb, as, inv.id, x.fiscalNumber);
      resultType = "invoice"; resultId = inv.id;
    } else {
      const x = e.payload as ReceiptPayload;
      const rc = await I.recordReceipt(txDb, as, {
        clientId: x.clientId, receivedDate: x.date, currency: x.currency, amount: x.amount, method: x.method, bankRef: x.reference || null,
        allocations: x.allocations.filter((a) => a.invoiceId && a.amount?.trim()),
      });
      await recordEvent(tx, ctx, "receipt", rc.id, `Historical receipt. ${note}`, "cto");
      resultType = "receipt"; resultId = rc.id;
    }
    // Files attached while capturing move to the new record.
    await tx.update(attachments).set({ ownerType: resultType, ownerId: resultId }).where(and(eq(attachments.ownerType, "historical_entry"), eq(attachments.ownerId, id)));
    await tx.update(historicalEntries).set({ status: "confirmed", reviewedById: ctx.userId, reviewedAt: new Date(), resultType, resultId, updatedAt: new Date() }).where(eq(historicalEntries.id, id));
    await notify(tx, ctx, { userIds: [e.capturedById], sms: false, title: `Historical entry confirmed: ${e.summary}`, link: `/j/${ctx.jv.code}/history/${id}` });
    await audit(tx, { actorId: ctx.userId, jvId: ctx.jv.id, action: "history.confirm", entityType: "historical_entry", entityId: id, after: { resultType, resultId } });
    return { resultType, resultId };
  });
}

export async function listEntries(db: Executor, ctx: Ctx, status?: string) {
  requirePerm(ctx, "view_finance");
  const conds = [eq(historicalEntries.jvId, ctx.jv.id)];
  if (status) conds.push(eq(historicalEntries.status, status));
  return db.select({ e: historicalEntries, by: users.name }).from(historicalEntries).innerJoin(users, eq(users.id, historicalEntries.capturedById))
    .where(and(...conds)).orderBy(desc(historicalEntries.createdAt)).limit(500);
}

/** Issued invoices of a client that can still take a payment, for the receipt form (including historical ones). */
export async function openInvoicesFor(db: Executor, ctx: Ctx) {
  return I.openInvoices(db, { ...ctx, roles: [...ctx.roles, "finance_officer"] });
}

export async function clientsOf(db: Executor, ctx: Ctx) {
  return db.select().from(clients).where(eq(clients.jvId, ctx.jv.id)).orderBy(asc(clients.name));
}

/** Opening balance report: every confirmed historical payment, by currency and category. */
export async function openingBalanceReport(db: Executor, ctx: Ctx) {
  requirePerm(ctx, "view_finance");
  const rows = await db.select({ r: requisitions, category: categories.name, project: projects.name }).from(requisitions)
    .leftJoin(categories, eq(categories.id, requisitions.categoryId)).leftJoin(projects, eq(projects.id, requisitions.projectId))
    .where(and(eq(requisitions.jvId, ctx.jv.id), eq(requisitions.isHistorical, true))).orderBy(asc(requisitions.historicalDate), asc(requisitions.number));
  const byCurrency: Record<string, number> = {};
  const byCategory: Record<string, Record<string, number>> = {};
  for (const x of rows) {
    byCurrency[x.r.currency] = (byCurrency[x.r.currency] ?? 0) + x.r.total;
    const c = x.category ?? "Uncategorised";
    byCategory[x.r.currency] ??= {};
    byCategory[x.r.currency][c] = (byCategory[x.r.currency][c] ?? 0) + x.r.total;
  }
  const flagged = rows.filter((x) => x.r.reviewFlags || (x.r.supportingDocs ?? "").toLowerCase() === "missing");
  return { rows, byCurrency, byCategory, flagged };
}

export { can };
