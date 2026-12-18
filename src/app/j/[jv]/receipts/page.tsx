import Link from "next/link";
import { guard, requireJv } from "@/lib/session";
import { db } from "@/db";
import { can } from "@/lib/access";
import { fmtDate } from "@/lib/dates";
import { clientsOf } from "@/lib/lookups";
import { listReceipts, RECEIPT_METHODS } from "@/services/income";
import { Empty, Money, PageHead, Panel, PeriodContext } from "@/components/ui";

export const metadata = { title: "Receipts" };

export default async function Receipts({ params, searchParams }: { params: Promise<{ jv: string }>; searchParams: Promise<{ allocate?: string; client?: string }> }) {
  const { jv } = await params;
  const sp = await searchParams;
  const ctx = await requireJv(jv);
  guard(ctx, "view_finance");
  const toAllocate = sp.allocate === "1";
  let rows = await listReceipts(db, ctx);
  if (toAllocate) rows = rows.filter((r) => r.unallocated > 0);
  if (sp.client) rows = rows.filter((r) => r.rc.clientId === sp.client);
  const cl = await clientsOf(ctx);
  const base = `/j/${jv}`;
  return (
    <>
      <PageHead title="Receipts" context={<>Money received from clients. Receipts increase JV Income held. The Finance Clerk records them; the Finance Officer allocates them to invoices. <PeriodContext jvName={ctx.jv.name} currencies={ctx.jv.currencies} /></>}
        actions={can(ctx, "record_receipt") ? <Link className="btn btn-primary" href={`${base}/receipts/new`}>Record receipt</Link> : null} />
      <form method="get" className="toolbar" style={{ display: "flex", gap: 8, alignItems: "end", marginBottom: 12, flexWrap: "wrap" }}>
        <div className="field"><label htmlFor="client">Client</label><select id="client" name="client" defaultValue={sp.client ?? ""}><option value="">All clients</option>{cl.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
        <label style={{ display: "flex", gap: 6, alignItems: "center", paddingBottom: 10 }}><input type="checkbox" name="allocate" value="1" defaultChecked={toAllocate} /> Not fully allocated only</label>
        <button className="btn btn-secondary" type="submit">Show</button>
      </form>
      <Panel flush>
        {rows.length ? (
          <table className="data"><thead><tr><th>Number</th><th>Date</th><th>Client</th><th>Method</th><th>Reference</th><th className="num">Amount</th><th className="num">To allocate</th></tr></thead>
            <tbody>{rows.map(({ rc, client, unallocated }) => (
              <tr key={rc.id}><td><Link href={`${base}/receipts/${rc.id}`}>{rc.number}</Link></td><td>{fmtDate(rc.receivedDate)}</td><td>{client}</td><td>{RECEIPT_METHODS[rc.method]}</td><td>{rc.bankRef}</td>
                <td className="num"><Money minor={rc.amount} currency={rc.currency} /></td>
                <td className="num">{unallocated > 0 ? (can(ctx, "allocate_receipt") ? <Link href={`${base}/receipts/${rc.id}`}><Money minor={unallocated} /> · Allocate</Link> : <Money minor={unallocated} />) : "–"}</td></tr>
            ))}</tbody></table>
        ) : <Empty title={toAllocate ? "Nothing waiting to be allocated" : "No receipts yet"}>{toAllocate ? null : "The Finance Clerk records client payments when they reach the bank."}</Empty>}
      </Panel>
    </>
  );
}
