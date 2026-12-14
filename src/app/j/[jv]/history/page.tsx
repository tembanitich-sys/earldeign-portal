import Link from "next/link";
import { requireJv } from "@/lib/session";
import { db } from "@/db";
import { can } from "@/lib/access";
import { fmtDate } from "@/lib/dates";
import { KIND_LABEL, listEntries, STATUS_LABEL, type Kind } from "@/services/history";
import { Empty, Money, PageHead, Panel, Status } from "@/components/ui";

export const metadata = { title: "Historical records" };

const TABS: [string, string][] = [["pending", "Waiting for CTO"], ["returned", "Returned"], ["confirmed", "Confirmed"], ["", "All"]];

export default async function History({ params, searchParams }: { params: Promise<{ jv: string }>; searchParams: Promise<{ status?: string }> }) {
  const { jv } = await params;
  const ctx = await requireJv(jv);
  const { status = "pending" } = await searchParams;
  const rows = await listEntries(db, ctx, status || undefined);
  const base = `/j/${jv}`;
  return (
    <>
      <PageHead title="Historical records" context="Past payments, invoices and receipts, captured one by one from the files by the Finance Clerk. Each goes into the books only after the CTO confirms it."
        actions={can(ctx, "capture_history") ? <>
          <Link className="btn btn-primary" href={`${base}/history/new?kind=payment`}>Capture a payment</Link>
          <Link className="btn btn-secondary" href={`${base}/history/new?kind=invoice`}>Capture an invoice</Link>
          <Link className="btn btn-secondary" href={`${base}/history/new?kind=receipt`}>Capture a receipt</Link>
        </> : null} />
      <nav className="tabs" aria-label="Filter">{TABS.map(([k, l]) => <Link key={k} href={`${base}/history${k ? `?status=${k}` : "?status="}`} aria-current={status === k ? "page" : undefined}>{l}</Link>)}</nav>
      <Panel flush>
        {rows.length ? (
          <table className="data">
            <thead><tr><th>Date</th><th>Type</th><th>Details</th><th>Captured by</th><th>Status</th><th className="num">Amount</th></tr></thead>
            <tbody>{rows.map(({ e, by }) => (
              <tr key={e.id}>
                <td>{fmtDate(e.entryDate)}</td><td>{KIND_LABEL[e.kind as Kind]}</td>
                <td className="wrap"><Link href={`${base}/history/${e.id}`}>{e.summary}</Link></td><td>{by}</td>
                <td><Status status={e.status === "confirmed" ? "closed" : e.status === "returned" ? "returned" : e.status === "withdrawn" ? "cancelled" : "cto_review"} label={STATUS_LABEL[e.status]} /></td>
                <td className="num"><Money minor={e.amount} currency={e.currency} /></td>
              </tr>
            ))}</tbody>
          </table>
        ) : <Empty title="Nothing here">{can(ctx, "capture_history") ? "Use the buttons above to capture records from the files, one at a time." : null}</Empty>}
      </Panel>
    </>
  );
}
