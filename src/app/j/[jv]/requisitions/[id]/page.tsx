import Link from "next/link";
import { notFound } from "next/navigation";
import { requireJv } from "@/lib/session";
import { db } from "@/db";
import { can, ROLE_LABEL } from "@/lib/access";
import { fmtDate, todayIso } from "@/lib/dates";
import { formatMinor, minorToInput } from "@/lib/money";
import { categoriesOf, eventsOf, projectsOf, userName } from "@/lib/lookups";
import { balances, entriesForSources, ENTRY_LABEL } from "@/lib/ledger";
import { fundingLabel } from "@/lib/funding";
import { hasSignedCopy, listDisbursements, POSTED_STATUSES, REQ_STATUS_LABEL, requisitionDetail } from "@/services/requisitions";
import { listAttachments } from "@/services/attachments";
import { pendingChangeFor } from "@/services/changes";
import { requisitionStepAction } from "../../actions";
import { ActionForm, AmountInput, Submit } from "@/components/forms";
import { Attachments, Hidden, Timeline } from "@/components/doc-parts";
import { Facts, Money, Notice, PageHead, Panel, Status } from "@/components/ui";

export default async function RequisitionPage({ params }: { params: Promise<{ jv: string; id: string }> }) {
  const { jv, id } = await params;
  const ctx = await requireJv(jv);
  const d = await requisitionDetail(db, ctx, id).catch(() => null);
  if (!d) notFound();
  const { r, lines, supplierLink } = d;
  // Current balances in this requisition's currency, for people who can see the books.
  const [bal] = can(ctx, "view_finance") ? await balances(db, ctx.jv.id, [r.currency]) : [];
  const base = `/j/${jv}`;
  const projects = await projectsOf(ctx, false);
  const cats = await categoriesOf(ctx, false);
  const events = await eventsOf(ctx, "requisition", id);
  const files = await listAttachments(db, ctx, "requisition", id);
  const entries = can(ctx, "view_finance") ? await entriesForSources(db, "requisition", [id]) : [];
  const pending = await pendingChangeFor(db, "requisition", id);
  const mine = r.requesterId === ctx.userId;
  const posted = r.isHistorical || POSTED_STATUSES.includes(r.status);
  const step = (name: string) => <Hidden jv={jv} id={id} />;
  const paid = await listDisbursements(db, id);
  const signed = await hasSignedCopy(db, r);
  const pendingAmt = r.total - r.disbursedTotal - (r.cancelledRemainder ?? 0);

  return (
    <>
      <PageHead title={r.number} crumbs={<Link href={`${base}/requisitions`}>Requisitions</Link>}
        context={<>{ctx.jv.name} · {r.currency} · <Status status={r.isHistorical ? "historical" : r.status} label={r.isHistorical ? "Historical entry" : REQ_STATUS_LABEL[r.status]} /></>}
        actions={<>
          <a className="btn btn-secondary" href={`/api/pdf/${jv}/requisition/${id}`} target="_blank" rel="noopener">Print PDF</a>
          {mine && ["draft", "returned"].includes(r.status) ? <Link className="btn btn-secondary" href={`${base}/requisitions/${id}/edit`}>Edit</Link> : null}
          {posted && can(ctx, "propose_change") && !pending ? <Link className="btn btn-secondary" href={`${base}/changes/new?type=requisition&id=${id}`}>Propose a change</Link> : null}
        </>} />

      {pending ? <Notice kind="warning" title={`Change pending: ${pending.number}`}>A proposed change to this requisition is waiting for authorisation. Balances do not change until it is authorised. <Link href={`${base}/changes/${pending.id}`}>View the change request</Link>.</Notice> : null}
      {r.reviewFlags ? <Notice kind="warning" title="Review flags from the manual recon">{r.reviewFlags}</Notice> : null}

      {/* -------- workflow actions -------- */}
      {mine && ["draft", "returned"].includes(r.status) ? (
        <Panel title={r.status === "returned" ? "Returned for correction" : "Draft"}>
          <p>{r.status === "returned" ? "Edit the requisition to address the comments below, then resubmit." : "This requisition has not been submitted yet."}</p>
          <ActionForm action={requisitionStepAction}>{step("submit")}<input type="hidden" name="step" value="submit" />
            <div className="form-actions"><Submit>Submit for {r.requesterRole === "project_coordinator" ? "CTO review" : "the Finance Clerk's check"}</Submit></div>
          </ActionForm>
        </Panel>
      ) : null}

      {r.status === "cto_review" && can(ctx, "cto_review") && !mine ? (
        <Panel title="CTO review">
          <ActionForm action={requisitionStepAction}>{step("cto")}<input type="hidden" name="step" value="cto" />
            <div className="field"><label htmlFor="comment">Comment</label><textarea id="comment" name="comment" /><span className="hint">Required when returning or rejecting.</span></div>
            <div className="form-actions"><Submit name="decision" value="approve">Forward to the Finance Clerk</Submit><Submit variant="secondary" name="decision" value="return">Return for correction</Submit><Submit variant="destructive" name="decision" value="reject" confirm="Reject this requisition? This cannot be undone.">Reject</Submit></div>
          </ActionForm>
        </Panel>
      ) : null}

      {r.status === "clerk_check" && can(ctx, "clerk_check") && !mine ? (
        <Panel title="Finance Clerk check">
          <p className="small muted">Check the payee, amounts and supporting documents. Acknowledging is not an approval: it sends the requisition to the Finance Officer.</p>
          <ActionForm action={requisitionStepAction}>{step("clerk")}<input type="hidden" name="step" value="clerk" />
            <div className="field"><label htmlFor="comment">Comment</label><textarea id="comment" name="comment" /><span className="hint">Required when returning.</span></div>
            <div className="form-actions"><Submit name="decision" value="acknowledge">Acknowledge and send to Finance Officer</Submit><Submit variant="secondary" name="decision" value="return">Return for correction</Submit></div>
          </ActionForm>
        </Panel>
      ) : null}

      {r.status === "finance_review" && can(ctx, "finance_review") && !mine ? (
        <Panel title="Finance Officer approval">
          <ActionForm action={requisitionStepAction}>{step("finance")}<input type="hidden" name="step" value="finance" />
            <div className="field"><span className="label">Funding</span>
              <div className="radio-cards">
                <label><input type="radio" name="payFrom" value="funding_partner" defaultChecked={r.payFrom === "funding_partner"} /><span><strong>Loan</strong><br /><span className="small muted">Increases the loan by {r.currency} {formatMinor(r.total)}{bal ? <>: from {formatMinor(bal.loan)} to {formatMinor(bal.loan + r.total)}</> : null}.</span></span></label>
                <label><input type="radio" name="payFrom" value="jv_income" defaultChecked={r.payFrom === "jv_income"} /><span><strong>JV Income</strong><br /><span className="small muted">Uses income already received; the loan does not change overall.{bal ? <> {r.currency} {formatMinor(bal.incomeHeld)} held{bal.incomeHeld < r.total ? ": not enough for this requisition" : ""}.</> : null}</span></span></label>
              </div>
            </div>
            <div className="field"><label htmlFor="comment">Comment</label><textarea id="comment" name="comment" /><span className="hint">Required when returning or rejecting.</span></div>
            <div className="form-actions"><Submit name="decision" value="approve">Approve</Submit><Submit variant="secondary" name="decision" value="return">Return for correction</Submit><Submit variant="destructive" name="decision" value="reject" confirm="Reject this requisition? This cannot be undone.">Reject</Submit></div>
          </ActionForm>
        </Panel>
      ) : null}

      {["approved", "part_disbursed"].includes(r.status) && can(ctx, "disburse") && !signed ? (
        <Panel title="1. Print, sign, upload">
          <p>Print the requisition and get it signed by all signatories, including the <strong>CEO</strong>. Then upload the scan of the signed copy. Payment can be recorded once it is on file.</p>
          <ActionForm action={requisitionStepAction}>{step("signed")}<input type="hidden" name="step" value="signed" />
            <div className="form-row">
              <div className="field"><a className="btn btn-secondary" href={`/api/pdf/${jv}/requisition/${id}`} target="_blank" rel="noopener">Print PDF</a></div>
              <div className="field"><label htmlFor="signed">Signed copy (PDF, JPG or PNG)</label><input id="signed" type="file" name="signed" accept=".pdf,.jpg,.jpeg,.png" required /></div>
            </div>
            <div className="form-actions"><Submit>Upload signed copy</Submit></div>
          </ActionForm>
        </Panel>
      ) : null}

      {["approved", "part_disbursed"].includes(r.status) && can(ctx, "disburse") && signed ? (
        r.approvedById === ctx.userId || mine ? <Notice>You approved or raised this requisition, so another Finance Clerk must record the payment.</Notice> : (
          <Panel title={r.status === "part_disbursed" ? "Record another payment" : "2. Record the payment"}>
            <p className="small muted">Enter the amount actually paid. If it is less than the balance, the rest stays pending and can be paid later.</p>
            <div key={r.disbursedTotal}><ActionForm action={requisitionStepAction}>{step("disburse")}<input type="hidden" name="step" value="disburse" />
              <div className="form-row">
                <div className="field"><label htmlFor="amount">Amount paid</label><AmountInput id="amount" name="amount" currency={r.currency} defaultValue={minorToInput(pendingAmt)} /><span className="hint">Balance pending: {r.currency} {formatMinor(pendingAmt)}</span></div>
                <div className="field"><label htmlFor="method">Method</label><select id="method" name="method" defaultValue={r.paymentMethod}><option value="bank_transfer">Bank transfer</option><option value="cash">Cash</option></select></div>
                <div className="field"><label htmlFor="date">Date paid</label><input id="date" type="date" name="date" defaultValue={todayIso()} max={todayIso()} /></div>
              </div>
              <div className="form-row">
                <div className="field"><label htmlFor="reference">Bank or cash reference</label><input id="reference" name="reference" /><span className="hint">Required for bank transfers.</span></div>
                <div className="field"><label htmlFor="pop">Proof of payment</label><input id="pop" type="file" name="pop" accept=".pdf,.jpg,.jpeg,.png" /></div>
              </div>
              <div className="form-actions"><Submit confirm="Record this payment? It posts to the loan book.">Record payment</Submit></div>
            </ActionForm></div>
          </Panel>
        )
      ) : null}

      {["approved", "part_disbursed"].includes(r.status) && can(ctx, "finance_review") ? (
        <Panel title={r.status === "part_disbursed" ? "Cancel the unpaid balance" : "Cancel before payment"}>
          <p className="small muted">{r.status === "part_disbursed" ? `Closes the remaining ${r.currency} ${formatMinor(pendingAmt)} so it will not be paid.` : "Cancels this approved requisition before anything is paid."}</p>
          <ActionForm action={requisitionStepAction}>{step("cr")}<input type="hidden" name="step" value="cancel_remainder" />
            <div className="field"><label htmlFor="cr-comment">Reason</label><input id="cr-comment" name="comment" required /></div>
            <div className="form-actions"><Submit variant="secondary" confirm="Cancel the unpaid balance? This cannot be undone.">Cancel the balance</Submit></div>
          </ActionForm>
        </Panel>
      ) : null}

      {mine && ["draft", "returned", "cto_review", "clerk_check", "finance_review"].includes(r.status) ? (
        <ActionForm action={requisitionStepAction} className="no-print">{step("cancel")}<input type="hidden" name="step" value="cancel" />
          <div className="form-actions" style={{ marginBottom: 24 }}><Submit variant="tertiary" confirm="Cancel this requisition?">Cancel this requisition</Submit></div>
        </ActionForm>
      ) : null}

      <div className="grid-2">
        <Panel title="Details">
          <Facts items={[
            ["Requested by", `${await userName(r.requesterId)} (${ROLE_LABEL[r.requesterRole]})`],
            ["Project", projects.find((p) => p.id === r.projectId)?.name],
            ["Category", cats.find((c) => c.id === r.categoryId)?.name],
            ["Payee", r.payee],
            ["End supplier", r.endSupplier],
            ["Payment method", r.paymentMethod === "cash" ? "Cash" : r.paymentMethod === "bank_transfer" ? "Bank transfer" : "Not recorded"],
            ["Payee bank details", r.payeeBankDetails ? <span className="pre">{r.payeeBankDetails}</span> : null],
            ["Funding", fundingLabel(r.payFrom)],
            ["Urgency", r.urgency === "urgent" ? "Urgent" : "Normal"],
            ["Required by", r.requiredBy ? fmtDate(r.requiredBy) : null],
            [r.isHistorical ? "Description" : "Justification", r.isHistorical ? r.historicalDescription : r.justification],
            ["Supplier invoice", supplierLink ? <Link href={`${base}/supplier-invoices/${supplierLink.si.id}`}>{supplierLink.si.supplier} {supplierLink.si.supplierInvoiceNo}</Link> : null],
            ...(r.parentRequisitionId ? [["Supplementary to", <Link key="p" href={`${base}/requisitions/${r.parentRequisitionId}`}>Original requisition</Link>] as [string, React.ReactNode]] : []),
            ...(r.isHistorical ? [["Supporting documents", r.supportingDocs] as [string, React.ReactNode]] : []),
          ]} />
        </Panel>
        <Panel title="Payment">
          <Facts items={[
            ["Amount requested", <Money key="a" minor={r.total} currency={r.currency} strong />],
            ["Paid so far", <Money key="p" minor={r.disbursedTotal} currency={r.currency} />],
            ["Balance pending", <Money key="b" minor={pendingAmt} currency={r.currency} />],
            ...(r.cancelledRemainder ? [["Balance cancelled", <span key="c"><Money minor={r.cancelledRemainder} currency={r.currency} /> · {r.remainderReason}</span>] as [string, React.ReactNode]] : []),
            [r.isHistorical ? "Date paid" : "Last payment", fmtDate(r.isHistorical ? r.historicalDate : r.disbursedAt)],
            ["Checked by (Finance Clerk)", await userName(r.checkedById)],
            ["Approved by (Finance Officer)", await userName(r.approvedById)],
            ["Signed copy", signed ? "On file" : r.isHistorical ? "Not required (historical)" : "Not uploaded yet"],
          ]} />
        </Panel>
        {bal ? (
          <Panel title={`Current balances (${r.currency})`}>
            <Facts items={[
              ["Loan balance", <Money key="l" currency={r.currency} minor={bal.loan} />],
              ["JV Income held", <Money key="i" currency={r.currency} minor={bal.incomeHeld} />],
              ["Net position", <Money key="n" currency={r.currency} minor={bal.net} />],
              ["As at", fmtDate(todayIso())],
            ]} />
          </Panel>
        ) : null}
      </div>

      {paid.length ? (
        <Panel title="Payments" flush>
          <table className="data">
            <thead><tr><th>Date</th><th>Method</th><th>Reference</th><th>Recorded by</th><th className="num">Amount</th></tr></thead>
            <tbody>{paid.map(({ d, by }) => <tr key={d.id}><td>{fmtDate(d.disbursedOn)}</td><td>{d.method === "cash" ? "Cash" : "Bank transfer"}</td><td>{d.reference ?? "–"}</td><td>{by}</td><td className="num"><Money minor={d.amount} currency={r.currency} /></td></tr>)}</tbody>
          </table>
        </Panel>
      ) : null}

      <Panel title="Line items" flush>
        <table className="data">
          <thead><tr><th>Description</th><th className="num">Quantity</th><th className="num">Unit cost</th><th className="num">Total</th></tr></thead>
          <tbody>
            {lines.map((l) => <tr key={l.id}><td className="wrap">{l.description}</td><td className="num">{l.quantity}</td><td className="num"><Money minor={l.unitCost} /></td><td className="num"><Money minor={l.lineTotal} /></td></tr>)}
            <tr className="grand"><td colSpan={3}>Total</td><td className="num"><Money minor={r.total} currency={r.currency} /></td></tr>
          </tbody>
        </table>
      </Panel>

      {entries.length ? (
        <Panel title="Loan book entries" flush>
          <table className="data">
            <thead><tr><th>Date</th><th>Entry</th><th>Description</th><th className="num">Loan effect</th><th className="num">Income held effect</th></tr></thead>
            <tbody>{entries.map((e) => <tr key={e.id}><td>{fmtDate(e.entryDate)}</td><td>{ENTRY_LABEL[e.type]}{e.priorPeriodAdjustment ? <span className="tag" style={{ marginLeft: 6 }}>Prior period</span> : null}</td><td className="wrap">{e.description}</td><td className="num"><Money minor={e.loanDelta} /></td><td className="num"><Money minor={e.incomeDelta} /></td></tr>)}</tbody>
          </table>
        </Panel>
      ) : null}

      <div className="grid-2">
        <Panel title="Files">
          <Attachments jv={jv} ownerType="requisition" ownerId={id} items={files} back={`${base}/requisitions/${id}`}
            canUpload={(mine || (can(ctx, "view_finance") && !ctx.roles.every((x) => x === "director" || x === "partner_viewer"))) && r.status !== "cancelled"} />
        </Panel>
        <Panel title="History"><Timeline events={events} /></Panel>
      </div>
    </>
  );
}
