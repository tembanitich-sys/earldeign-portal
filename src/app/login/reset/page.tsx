import Link from "next/link";
import { db } from "@/db";
import { PASSWORD_HINT } from "@/lib/passwords";
import { AuthShell } from "@/components/auth-shell";
import { ActionForm, Submit } from "@/components/forms";
import { resetTokenValid } from "@/services/password-reset";
import { resetPasswordAction } from "../actions";

export const metadata = { title: "Choose a new password" };

export default async function ResetPasswordPage({ searchParams }: { searchParams: Promise<{ token?: string; jv?: string }> }) {
  const { token = "", jv: raw } = await searchParams;
  const jv = raw && /^[a-z][a-z0-9-]{1,30}$/.test(raw) ? raw : null;
  const forgot = jv ? `/login/forgot?jv=${jv}` : "/login/forgot";
  if (!(await resetTokenValid(db, token))) {
    return (
      <AuthShell jv={jv} title="Link expired" intro="This reset link has expired or was already used. Links work once and last 30 minutes.">
        <p><Link className="btn" href={forgot}>Ask for a new link</Link></p>
      </AuthShell>
    );
  }
  return (
    <AuthShell jv={jv} title="Choose a new password" intro="After saving, you will be signed out everywhere and can sign in with the new password.">
      <ActionForm action={resetPasswordAction}>
        <input type="hidden" name="token" value={token} />
        {jv ? <input type="hidden" name="jv" value={jv} /> : null}
        <div className="field"><label htmlFor="next">New password</label><input id="next" name="next" type="password" autoComplete="new-password" required /><span className="hint">{PASSWORD_HINT}</span></div>
        <div className="field"><label htmlFor="confirm">Confirm new password</label><input id="confirm" name="confirm" type="password" autoComplete="new-password" required /></div>
        <div className="form-actions"><Submit>Save new password</Submit></div>
      </ActionForm>
    </AuthShell>
  );
}
