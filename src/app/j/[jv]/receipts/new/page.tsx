import Link from "next/link";
import { guard, requireJv } from "@/lib/session";
import { can } from "@/lib/access";
import { todayIso } from "@/lib/dates";
import { ccyLabels, clientsOf } from "@/lib/lookups";
import { RECEIPT_METHODS } from "@/services/income";
import { recordReceiptAction } from "../../actions";
import { ActionForm, AmountInput, Submit } from "@/components/forms";
import { Hidden } from "@/components/doc-parts";
import { Notice, PageHead, Panel } from "@/components/ui";

export const metadata = { title: "Record receipt" };

/** Finance Clerk records money received. The Finance Officer then allocates it to invoices (DECISIONS.md 31). */
export default async function NewReceipt({ params, searchParams }: { params: Promise<{ jv: string }>; searchParams: Promise<{ client?: string; currency?: string }> }) {
  const { jv } = await params;
  const sp = await searchParams;
  const ctx = await requireJv(jv);
  guard(ctx, "record_receipt");
  const cl = await clientsOf(ctx);
  const currency = ctx.jv.currencies.includes(sp.currency ?? "") ? sp.currency! : ctx.jv.currencies[0];
  return (
    <>
      <PageHead title="Record receipt" crumbs={<Link href={`/j/${jv}/receipts`}>Receipts</Link>}
        context="Money received from a client, current or from the records. The Finance Officer then allocates it to the client's invoices." />
      {cl.length === 0 ? <Notice kind="warning" title="No clients yet">{can(ctx, "manage_clients") ? <Link href={`/j/${jv}/clients/new?back=/j/${jv}/receipts/new`}>Add the client first</Link> : "Ask the Finance Officer to add the client."}</Notice> : null}
      <Panel>
        <ActionForm action={recordReceiptAction}><Hidden jv={jv} />
          <div className="form-row">
            <div className="field"><label htmlFor="clientId">Received from</label><select id="clientId" name="clientId" defaultValue={sp.client ?? ""} required><option value="">Choose a client</option>{cl.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
            <div className="field"><label htmlFor="receivedDate">Date received</label><input id="receivedDate" type="date" name="receivedDate" defaultValue={todayIso()} max={todayIso()} /><span className="hint">For a past payment, use the date on the bank statement or receipt book.</span></div>
          </div>
          <div className="form-row">
            <div className="field"><label htmlFor="currency">Currency</label><select id="currency" name="currency" defaultValue={currency}>{ctx.jv.currencies.map((c) => <option key={c} value={c}>{ccyLabels[c]}</option>)}</select></div>
            <div className="field"><label htmlFor="amount">Amount received</label><AmountInput id="amount" name="amount" /></div>
          </div>
          <div className="form-row">
            <div className="field"><label htmlFor="method">How it was paid</label><select id="method" name="method">{Object.entries(RECEIPT_METHODS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
            <div className="field"><label htmlFor="bankRef">Reference</label><input id="bankRef" name="bankRef" /><span className="hint">Bank transfer or mobile money reference; receipt book number for cash.</span></div>
          </div>
          <div className="field"><label htmlFor="file">Proof of payment</label><input id="file" type="file" name="file" accept=".pdf,.jpg,.jpeg,.png" /></div>
          <div className="form-actions"><Submit>Record receipt</Submit><span className="small muted">The Finance Officer is notified to allocate it.</span></div>
        </ActionForm>
      </Panel>
    </>
  );
}
