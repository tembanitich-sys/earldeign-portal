import Link from "next/link";
import { notFound } from "next/navigation";
import { requireJv } from "@/lib/session";
import { db } from "@/db";
import { can } from "@/lib/access";
import { categoriesOf, projectsOf } from "@/lib/lookups";
import { clientsOf, KIND_LABEL, openInvoicesFor, type Kind } from "@/services/history";
import { HistoryForm } from "@/components/history-form";
import { PageHead, Panel } from "@/components/ui";

export const metadata = { title: "Capture a historical record" };

export default async function NewHistory({ params, searchParams }: { params: Promise<{ jv: string }>; searchParams: Promise<{ kind?: string }> }) {
  const { jv } = await params;
  const ctx = await requireJv(jv);
  if (!can(ctx, "capture_history")) notFound();
  const { kind = "payment" } = await searchParams;
  if (!["payment", "invoice", "receipt"].includes(kind)) notFound();
  return (
    <>
      <PageHead title={`Capture: ${KIND_LABEL[kind as Kind]}`} crumbs={<Link href={`/j/${jv}/history`}>Historical records</Link>}
        context="Copy the details from the original document. The CTO checks and confirms it before it reaches the books." />
      <Panel>
        <HistoryForm jv={jv} kind={kind as Kind} currencies={ctx.jv.currencies} projects={await projectsOf(ctx, true)} categories={await categoriesOf(ctx, true)}
          clients={await clientsOf(db, ctx)} openInvoices={await openInvoicesFor(db, ctx)} vatPercent={(ctx.jv.vatRateBp / 100).toString()} />
      </Panel>
    </>
  );
}
