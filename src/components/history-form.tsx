import { ActionForm, AmountInput, Submit } from "@/components/forms";
import { Hidden } from "@/components/doc-parts";
import { RECEIPT_METHODS } from "@/services/income";
import { todayIso } from "@/lib/dates";
import { formatMinor, minorToInput } from "@/lib/money";
import { historyCaptureAction } from "@/app/j/[jv]/actions";

type Opt = { id: string; name: string };
type OpenInv = { inv: { id: string; number: string; currency: string; clientId: string; notes: string | null }; client: string; outstanding: number };

/** One form for the three kinds of historical record. `values` pre-fills it when editing. */
export function HistoryForm({ jv, kind, id, values, currencies, projects, categories, clients, openInvoices, vatPercent }: {
  jv: string; kind: "payment" | "invoice" | "receipt"; id?: string; values?: Record<string, unknown>;
  currencies: string[]; projects: Opt[]; categories: Opt[]; clients: Opt[]; openInvoices: OpenInv[]; vatPercent: string;
}) {
  const v = (k: string) => (values?.[k] as string | undefined) ?? "";
  const cur = <div className="field"><label htmlFor="currency">Currency</label><select id="currency" name="currency" defaultValue={v("currency") || currencies[0]}>{currencies.map((c) => <option key={c}>{c}</option>)}</select></div>;
  const file = <div className="field"><label htmlFor="file">Original document (scan)</label><input id="file" type="file" name="file" accept=".pdf,.jpg,.jpeg,.png" /><span className="hint">Helps the CTO check the entry. More files can be added after saving.</span></div>;
  const allocs = (values?.allocations as { invoiceId: string; amount: string }[] | undefined) ?? [];
  return (
    <ActionForm action={historyCaptureAction}><Hidden jv={jv} id={id} /><input type="hidden" name="kind" value={kind} />
      {kind === "payment" ? (<>
        <div className="form-row">
          <div className="field"><label htmlFor="date">Date paid</label><input id="date" type="date" name="date" max={todayIso()} defaultValue={v("date")} required /></div>
          <div className="field"><label htmlFor="payee">Paid to</label><input id="payee" name="payee" defaultValue={v("payee")} required /></div>
          <div className="field"><label htmlFor="endSupplier">End supplier (if different)</label><input id="endSupplier" name="endSupplier" defaultValue={v("endSupplier")} /></div>
        </div>
        <div className="field"><label htmlFor="description">What it was for</label><input id="description" name="description" defaultValue={v("description")} required /></div>
        <div className="form-row">
          {cur}
          <div className="field"><label htmlFor="amount">Amount paid</label><AmountInput id="amount" name="amount" defaultValue={v("amount")} required /></div>
          <div className="field"><label htmlFor="payFrom">Funding</label><select id="payFrom" name="payFrom" defaultValue={v("payFrom") || "funding_partner"}><option value="funding_partner">Loan</option><option value="jv_income">JV Income</option></select></div>
        </div>
        <div className="form-row">
          <div className="field"><label htmlFor="projectId">Project</label><select id="projectId" name="projectId" defaultValue={v("projectId")}><option value="">None</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></div>
          <div className="field"><label htmlFor="categoryId">Category</label><select id="categoryId" name="categoryId" defaultValue={v("categoryId")}><option value="">None</option>{categories.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></div>
          <div className="field"><label htmlFor="method">Method</label><select id="method" name="method" defaultValue={v("method") || "bank_transfer"}><option value="bank_transfer">Bank transfer</option><option value="cash">Cash</option></select></div>
        </div>
        <div className="field"><label htmlFor="reference">Reference (voucher, bank ref)</label><input id="reference" name="reference" defaultValue={v("reference")} /></div>
      </>) : kind === "invoice" ? (<>
        <div className="form-row">
          <div className="field"><label htmlFor="clientId">Client</label><select id="clientId" name="clientId" defaultValue={v("clientId")} required><option value="">Choose…</option>{clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select><span className="hint">Not listed? Add the client under Clients first.</span></div>
          <div className="field"><label htmlFor="originalNumber">Invoice number on the original</label><input id="originalNumber" name="originalNumber" defaultValue={v("originalNumber")} required /></div>
          <div className="field"><label htmlFor="fiscalNumber">Fiscal invoice number</label><input id="fiscalNumber" name="fiscalNumber" defaultValue={v("fiscalNumber")} required /></div>
        </div>
        <div className="form-row">
          <div className="field"><label htmlFor="issueDate">Invoice date</label><input id="issueDate" type="date" name="issueDate" max={todayIso()} defaultValue={v("issueDate")} required /></div>
          <div className="field"><label htmlFor="dueDate">Due date</label><input id="dueDate" type="date" name="dueDate" defaultValue={v("dueDate")} /></div>
          <div className="field"><label htmlFor="projectId">Project</label><select id="projectId" name="projectId" defaultValue={v("projectId")}><option value="">None</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></div>
        </div>
        <div className="field"><label htmlFor="description">What was invoiced</label><input id="description" name="description" defaultValue={v("description")} required /></div>
        <div className="form-row">
          {cur}
          <div className="field"><label htmlFor="amount">Amount before VAT</label><AmountInput id="amount" name="amount" defaultValue={v("amount")} required /></div>
          <div className="field"><label htmlFor="vat">VAT</label><select id="vat" name="vat" defaultValue={v("vat") || "standard"}><option value="standard">Standard ({vatPercent}%)</option><option value="zero">Zero-rated / none</option></select></div>
        </div>
        <p className="small muted">Payments against this invoice, including part payments, are captured as receipts once the invoice is confirmed.</p>
      </>) : (<>
        <div className="form-row">
          <div className="field"><label htmlFor="clientId">Received from</label><select id="clientId" name="clientId" defaultValue={v("clientId")} required><option value="">Choose…</option>{clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
          <div className="field"><label htmlFor="date">Date received</label><input id="date" type="date" name="date" max={todayIso()} defaultValue={v("date")} required /></div>
          <div className="field"><label htmlFor="method">Method</label><select id="method" name="method" defaultValue={v("method") || "bank_transfer"}>{Object.entries(RECEIPT_METHODS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
        </div>
        <div className="form-row">
          {cur}
          <div className="field"><label htmlFor="amount">Amount received</label><AmountInput id="amount" name="amount" defaultValue={v("amount")} required /></div>
          <div className="field"><label htmlFor="reference">Bank reference</label><input id="reference" name="reference" defaultValue={v("reference")} /></div>
        </div>
        <div className="field"><span className="label">Paid against invoices (part payments allowed)</span>
          {openInvoices.length ? [0, 1, 2].map((i) => (
            <div className="form-row" key={i}>
              <div className="field"><select name="alloc_invoice" aria-label={`Invoice ${i + 1}`} defaultValue={allocs[i]?.invoiceId ?? ""}><option value="">{i === 0 ? "Choose an invoice…" : "Another invoice (optional)"}</option>
                {openInvoices.map((o) => <option key={o.inv.id} value={o.inv.id}>{o.client}: {o.inv.number}{o.inv.notes?.startsWith("Original invoice no.") ? ` (${o.inv.notes.split(".")[1]?.replace(" no", "").trim() ?? ""})` : ""}, {o.inv.currency} {formatMinor(o.outstanding)} open</option>)}
              </select></div>
              <div className="field"><AmountInput name="alloc_amount" ariaLabel={`Amount for invoice ${i + 1}`} defaultValue={allocs[i]?.amount ?? ""} /></div>
            </div>
          )) : <p className="small muted">No confirmed invoices are open yet. Capture and confirm the invoice first, or save the receipt without an invoice (it is held as the client's credit).</p>}
        </div>
      </>)}
      {id ? null : file}
      <div className="form-actions"><Submit>{id ? "Save and send to CTO again" : "Save and send to CTO"}</Submit></div>
    </ActionForm>
  );
}
export { minorToInput };
