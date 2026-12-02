import Link from "next/link";
import { AuthShell } from "@/components/auth-shell";
import { ActionForm, Submit } from "@/components/forms";
import { forgotPasswordAction } from "../actions";

export const metadata = { title: "Forgotten password" };

export default async function ForgotPasswordPage({ searchParams }: { searchParams: Promise<{ jv?: string }> }) {
  const { jv: raw } = await searchParams;
  const jv = raw && /^[a-z][a-z0-9-]{1,30}$/.test(raw) ? raw : null;
  return (
    <AuthShell jv={jv} title="Forgotten password" intro="Enter the email address you sign in with. We will email you a link to choose a new password.">
      <ActionForm action={forgotPasswordAction}>
        {jv ? <input type="hidden" name="jv" value={jv} /> : null}
        <div className="field"><label htmlFor="email">Email</label><input id="email" name="email" type="email" autoComplete="username" required /></div>
        <div className="form-actions"><Submit>Email me a reset link</Submit></div>
        <p className="small muted">If you have also lost your authenticator app, ask the Super Admin to reset your two-factor.</p>
        <p className="small"><Link href={jv ? `/login?jv=${jv}` : "/login"}>Back to sign in</Link></p>
      </ActionForm>
    </AuthShell>
  );
}
