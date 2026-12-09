import { db } from "@/db";
import { requireSuperAdmin } from "@/lib/session";
import { ROLE_LABEL } from "@/lib/access";
import { fmtDateTime } from "@/lib/dates";
import { listForAdmin } from "@/services/account-requests";
import { accountRequestDecisionAction } from "../actions";
import { ActionForm, Submit } from "@/components/forms";
import { Empty, PageHead, Panel, Status } from "@/components/ui";

export const metadata = { title: "Account requests" };

const STATUS_LABEL: Record<string, string> = { pending: "Waiting", approved: "Approved", declined: "Declined", cancelled: "Cancelled" };

export default async function Requests({ searchParams }: { searchParams: Promise<{ done?: string; email?: string }> }) {
  await requireSuperAdmin();
  const { done, email } = await searchParams;
  const doneMsg = done === "approved" ? `Approved. ${email} has been sent a welcome email with a temporary password.`
    : done === "added" ? `Approved. ${email} already had an account; the role was added and they were told.`
    : done === "declined" ? "Declined. The requester has been told why." : null;
  const rows = await listForAdmin(db);
  const pending = rows.filter((x) => x.r.status === "pending");
  const decided = rows.filter((x) => x.r.status !== "pending");
  return (
    <>
      <PageHead title="Account requests" context="Accounts the Finance Officer (Finance Clerks) or the CTO (Project Coordinators) asked for. Nothing is created until you approve; then the person gets the welcome email." />
      {doneMsg ? <div className="notice success" role="status"><div className="body">{doneMsg}</div></div> : null}
      <Panel title={`Waiting for you (${pending.length})`}>
        {pending.length ? pending.map(({ r, jvName, requester }) => (
          <div key={r.id} className="action-row" style={{ alignItems: "flex-start", gap: 16, paddingBottom: 16, marginBottom: 16, borderBottom: "1px solid var(--ei-line, #e5e7eb)" }}>
            <div style={{ flex: 1 }}>
              <strong>{r.name}</strong> · {r.email}{r.phone ? ` · ${r.phone}` : ""}
              <p className="small muted">{ROLE_LABEL[r.role]} in {jvName}. Asked by {requester} ({ROLE_LABEL[r.requestedRole]}), {fmtDateTime(r.createdAt)}.</p>
            </div>
            <ActionForm action={accountRequestDecisionAction} className="inline-form"><input type="hidden" name="id" value={r.id} /><input type="hidden" name="decision" value="approve" />
              <Submit small confirm={`Create the account for ${r.name} (${r.email}) as ${ROLE_LABEL[r.role]} in ${jvName}?`}>Approve</Submit>
            </ActionForm>
            <ActionForm action={accountRequestDecisionAction}><input type="hidden" name="id" value={r.id} /><input type="hidden" name="decision" value="decline" />
              <div style={{ display: "flex", gap: 8 }}><input name="note" placeholder="Reason for declining" aria-label="Reason for declining" style={{ minWidth: 200 }} /><Submit variant="secondary" small>Decline</Submit></div>
            </ActionForm>
          </div>
        )) : <Empty title="Nothing waiting" />}
      </Panel>
      <Panel title="Decided" flush>
        {decided.length ? (
          <table className="data"><thead><tr><th>Asked</th><th>Name</th><th>Role and JV</th><th>By</th><th>Status</th><th>Note</th></tr></thead>
            <tbody>{decided.map(({ r, jvName, requester }) => (
              <tr key={r.id}><td>{fmtDateTime(r.createdAt)}</td><td>{r.name}<div className="small muted">{r.email}</div></td><td>{ROLE_LABEL[r.role]}<div className="small muted">{jvName}</div></td><td>{requester}</td>
                <td><Status status={r.status} label={STATUS_LABEL[r.status]} /></td><td className="small">{r.decisionNote ?? ""}</td></tr>
            ))}</tbody></table>
        ) : <Empty title="None yet" />}
      </Panel>
    </>
  );
}
