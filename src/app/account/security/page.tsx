import Link from "next/link";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { requireUser } from "@/lib/session";
import { backupCodesLeft, maskEmail } from "@/services/two-factor";
import { AuthShell } from "@/components/auth-shell";

export const metadata = { title: "Two-factor sign-in" };

export default async function SecurityPage({ searchParams }: { searchParams: Promise<{ backup?: string; changed?: string }> }) {
  const u = await requireUser();
  if (!u.totpEnabled) redirect("/account/two-factor");
  const sp = await searchParams;
  const email = u.twoFactorMethod === "email";
  const left = await backupCodesLeft(db, u.id);
  return (
    <AuthShell title="Two-factor sign-in" intro={email ? <>On. You receive a code by email at {maskEmail(u.email)}.</> : "On. You use an authenticator app."}>
      {sp.changed ? <div className="notice success" role="status"><div className="body">Your sign-in method is changed. A confirmation email is on its way.</div></div> : null}
      {sp.backup !== undefined ? <div className="notice" role="status"><div className="body">You signed in with a backup code. {left === 0 ? "You have none left: make new ones now." : `${left} left.`}</div></div> : null}
      {email ? <p className="small">With email codes, the Super Admin resets your password if you forget it.</p> : <p className="small">If you lose your phone, sign in with a backup code, or ask the Super Admin to reset your two-factor.</p>}
      <div className="action-row" style={{ marginTop: 12 }}>
        <div><strong>Backup codes</strong><p className="small muted">{left > 0 ? `${left} unused.` : "None yet."} Use one if you cannot get a code.</p></div>
        <Link className="btn btn-secondary btn-sm" href="/account/backup-codes">{left > 0 ? "Make new codes" : "Make backup codes"}</Link>
      </div>
      <div className="action-row" style={{ marginTop: 12 }}>
        <div><strong>Sign-in method</strong><p className="small muted">{email ? "Switch to an authenticator app: works without data and keeps self-service password reset." : "Switch to codes by email."}</p></div>
        <Link className="btn btn-secondary btn-sm" href={`/account/two-factor?switch=1&method=${email ? "totp" : "email"}`}>{email ? "Use an authenticator app" : "Use email codes"}</Link>
      </div>
      <p style={{ marginTop: 16 }}><a className="btn btn-secondary" href="/">Back</a></p>
    </AuthShell>
  );
}
