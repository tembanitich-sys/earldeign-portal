import Link from "next/link";
import { notFound } from "next/navigation";
import { requireJv } from "@/lib/session";
import { db } from "@/db";
import { can } from "@/lib/access";
import { fmtDate, fmtDateTime } from "@/lib/dates";
import { categoriesOf, projectsOf, userName } from "@/lib/lookups";
import { fundingLabel } from "@/lib/funding";
import { clientsOf, getEntry, KIND_LABEL, openInvoicesFor, STATUS_LABEL, type Kind } from "@/services/history";
import { listAttachments } from "@/services/attachments";
import { RECEIPT_METHODS } from "@/services/income";
import { historyDecisionAction } from "../../actions";
import { HistoryForm } from "@/components/history-form";
import { ActionForm, Submit } from "@/components/forms";
import { Attachments, Hidden } from "@/components/doc-parts";
import { Facts, Money, Notice, PageHead, Panel, Status } from "@/components/ui";

export const metadata = { title: "Historical record" };

const RESULT_PATH: Record<string, string> = { requisition: "requisitions", invoice: "invoices", receipt: "receipts" };

export default async function HistoryEntry({ params, searchParams }: { params: Promise<{ jv: string; id: string }>; searchParams: Promise<{ saved?: string }> }) {
  const { jv, id } = await params;
  const ctx = await requireJv(jv);
  const e = await getEntry(db, ctx, id).catch(() => null);
  if (!e) notFound();
  const { saved } = await searchParams;
  const base = `/j/${jv}`;
  const p = e.payload as Record<string, string> & { allocations?: { invoiceId: string; amount: string }[] };
  const projects = await projectsOf(ctx, false);
  const cats = await categoriesOf(ctx, false);
  const clients = await clientsOf(db, ctx);
  const files = await listAttachments(db, ctx, "historical_entry", id);
  const mine = e.capturedById === ctx.userId;
  const editable = mine && can(ctx, "capture_history") && ["pending", "returned"].includes(e.status);
  const client = clients.find((c) => c.id === p.clientId)?.name;
  const facts: [string, React.ReactNode][] = e.kind === "payment" ? [
    ["Date paid", fmtDate(p.date)], ["Paid to", p.payee], ["End supplier", p.endSupplier], ["What it was for", p.description],
    ["Amount", <Money key="a" minor={e.amount} currency={e.currency} strong />], ["Funding", fundingLabel(p.payFrom)],
    ["Project", projects.find((x) => x.id === p.projectId)?.name], ["Category", cats.find((x) => x.id === p.categoryId)?.name],
    ["Method", p.method === "cash" ? "Cash" : "Bank transfer"], ["Reference", p.reference],
  ] : e.kind === "invoice" ? [
    ["Client", client], ["Original invoice no.", p.originalNumber], ["Fiscal invoice no.", p.fiscalNumber], ["Invoice date", fmtDate(p.issueDate)],
    ["Due date", p.dueDate ? fmtDate(p.dueDate) : null], ["What was invoiced", p.description], ["VAT", p.vat === "zero" ? "Zero-rated / none" : "Standard"],
    ["Total incl. VAT", <Money key="a" minor={e.amount} currency={e.currency} strong />], ["Project", projects.find((x) => x.id === p.projectId)?.name],
  ] : [
    ["Received from", client], ["Date received", fmtDate(p.date)], ["Amount", <Money key="a" minor={e.amount} currency={e.currency} strong />],
    ["Method", RECEIPT_METHODS[p.method]], ["Reference", p.reference],
    ["Paid against", p.allocations?.length ? `${p.allocations.length} invoice(s)` : "No invoice: held as client credit"],
  ];
  return (
    <>
      <PageHead title={KIND_LABEL[e.kind as Kind]} crumbs={<Link href={`${base}/history`}>Historical records</Link>}
        context={<>{e.summary} · <Status status={e.status === "confirmed" ? "closed" : e.status === "returned" ? "returned" : e.status === "withdrawn" ? "cancelled" : "cto_review"} label={STATUS_LABEL[e.status]} /></>} />
      {saved ? <Notice kind="success" title="Saved">The CTO has been asked to confirm it.</Notice> : null}
      {e.status === "returned" ? <Notice kind="warning" title="Returned by the CTO">{e.reviewNote}</Notice> : null}
      {e.status === "confirmed" && e.resultType && e.resultId ? <Notice kind="success" title="In the books">Confirmed by {await userName(e.reviewedById)} on {fmtDateTime(e.reviewedAt)}. <Link href={`${base}/${RESULT_PATH[e.resultType]}/${e.resultId}`}>Open the {e.resultType}</Link>.</Notice> : null}

      {e.status === "pending" && can(ctx, "verify_history") && !mine ? (
        <Panel title="Verify against the records">
          <p className="small muted">Check the details and the attached document. Confirming puts it in the books with the original date: the loan, JV Income and the client's invoices update straight away.</p>
          <ActionForm action={historyDecisionAction}><Hidden jv={jv} id={id} />
            <div className="field"><label htmlFor="note">Note</label><input id="note" name="note" /><span className="hint">Required when returning.</span></div>
            <div className="form-actions"><Submit name="decision" value="confirm" confirm="Confirm this entry? It goes into the books.">Confirm</Submit><Submit variant="secondary" name="decision" value="return">Return to Finance Clerk</Submit></div>
          </ActionForm>
        </Panel>
      ) : null}

      <div className="grid-2">
        <Panel title="Details"><Facts items={facts} /><p className="small muted" style={{ marginTop: 12 }}>Captured by {await userName(e.capturedById)}, {fmtDateTime(e.createdAt)}.</p></Panel>
        <Panel title="Documents">
          <Attachments jv={jv} ownerType="historical_entry" ownerId={id} items={files} back={`${base}/history/${id}`} canUpload={editable} kinds={["source_document", "pop", "other"]} />
        </Panel>
      </div>

      {editable ? (
        <Panel title="Edit">
          <HistoryForm jv={jv} kind={e.kind as Kind} id={id} values={p} currencies={ctx.jv.currencies} projects={await projectsOf(ctx, true)} categories={await categoriesOf(ctx, true)}
            clients={clients} openInvoices={await openInvoicesFor(db, ctx)} vatPercent={(ctx.jv.vatRateBp / 100).toString()} />
          <ActionForm action={historyDecisionAction}><Hidden jv={jv} id={id} />
            <div className="form-actions"><Submit variant="tertiary" name="decision" value="withdraw" confirm="Withdraw this entry?">Withdraw this entry</Submit></div>
          </ActionForm>
        </Panel>
      ) : null}
    </>
  );
}
