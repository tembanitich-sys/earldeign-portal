import { notFound } from "next/navigation";
import { requireJv } from "@/lib/session";
import { db } from "@/db";
import { ROLE_LABEL } from "@/lib/access";
import { fmtDate } from "@/lib/dates";
import { teamOf } from "@/services/account-requests";
import { accountRequestAction } from "../actions";
import { ActionForm, Submit } from "@/components/forms";
import { Hidden } from "@/components/doc-parts";
import { Empty, PageHead, Panel, Status } from "@/components/ui";

export const metadata = { title: "Team" };

const STATUS_LABEL: Record<string, string> = { pending: "Waiting for Super Admin", approved: "Approved", declined: "Declined", cancelled: "Cancelled" };

/** Finance Officer: Finance Clerks. CTO: Project Coordinators. Requests need the Super Admin's approval. */
export default async function Team({ params }: { params: Promise<{ jv: string }> }) {
  const { jv } = await params;
  const ctx = await requireJv(jv);
  const t = await teamOf(db, ctx);
  if (!t) notFound();
  const label = ROLE_LABEL[t.role];
  return (
    <>
      <PageHead title={`Team: ${label}s`} context={`${ctx.jv.name}. You can ask for ${label} accounts; the Super Admin approves each one before it works.`} />
      <div className="grid-2">
        <Panel title={`Request a new ${label}`}>
          <ActionForm action={accountRequestAction}><Hidden jv={jv} />
            <div className="field"><label htmlFor="name">Full name</label><input id="name" name="name" required /></div>
            <div className="field"><label htmlFor="email">Email</label><input id="email" name="email" type="email" required /><span className="hint">Check it carefully: the temporary password goes to this address.</span></div>
            <div className="field"><label htmlFor="phone">Mobile number (optional)</label><input id="phone" name="phone" inputMode="tel" placeholder="0771 234 567" /></div>
            <div className="form-actions"><Submit>Send for approval</Submit></div>
          </ActionForm>
        </Panel>
        <Panel title={`Current ${label}s`} flush>
          {t.members.length ? (
            <table className="data"><thead><tr><th>Name</th><th>Email</th><th>Status</th></tr></thead>
              <tbody>{t.members.map((m) => <tr key={m.id}><td>{m.name}</td><td>{m.email}</td><td>{m.active ? "Active" : "Deactivated"}</td></tr>)}</tbody></table>
          ) : <Empty title={`No ${label}s yet`}>Request one with the form.</Empty>}
          <p className="small muted" style={{ padding: "0 16px 12px" }}>To deactivate someone or change a role, ask the Super Admin.</p>
        </Panel>
      </div>
      <Panel title="Requests" flush>
        {t.requests.length ? (
          <table className="data"><thead><tr><th>Date</th><th>Name</th><th>Email</th><th>Status</th><th>Note</th><th /></tr></thead>
            <tbody>{t.requests.map((r) => (
              <tr key={r.id}>
                <td>{fmtDate(r.createdAt)}</td><td>{r.name}</td><td>{r.email}</td>
                <td><Status status={r.status} label={STATUS_LABEL[r.status]} /></td>
                <td className="small">{r.decisionNote ?? ""}</td>
                <td className="num">{r.status === "pending" && r.requestedById === ctx.userId ? (
                  <ActionForm action={accountRequestAction} className="inline-form"><Hidden jv={jv} /><input type="hidden" name="cancel" value={r.id} />
                    <Submit variant="tertiary" small confirm={`Cancel the request for ${r.name}?`}>Cancel</Submit></ActionForm>) : null}</td>
              </tr>
            ))}</tbody></table>
        ) : <Empty title="No requests yet" />}
      </Panel>
    </>
  );
}
