import Link from "next/link";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/session";
import { AuthShell } from "@/components/auth-shell";
import { ActionForm, Submit } from "@/components/forms";
import { loginAction } from "./actions";

export const metadata = { title: "Sign in" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ jv?: string; reset?: string; locked?: string }> }) {
  const { jv, reset, locked } = await searchParams;
  const forgot = jv && /^[a-z][a-z0-9-]{1,30}$/.test(jv) ? `/login/forgot?jv=${jv}` : "/login/forgot";
  if (await getSession()) redirect(jv && /^[a-z][a-z0-9-]{1,30}$/.test(jv) ? `/j/${jv}` : "/");
  return (
    <AuthShell jv={jv} title="Sign in" intro="Use the email address your Super Admin registered for you.">
      {locked ? <div className="notice error" role="alert"><div className="body">Too many wrong sign-in codes. The account is locked for 15 minutes.</div></div> : null}
      {reset ? <div className="notice success" role="status"><div className="body">Your password was changed. Sign in with the new one.</div></div> : null}
      <ActionForm action={loginAction}>
        <div className="field"><label htmlFor="email">Email</label><input id="email" name="email" type="email" autoComplete="username" required /></div>
        <div className="field"><label htmlFor="password">Password</label><input id="password" name="password" type="password" autoComplete="current-password" required /></div>
        <div className="form-actions"><Submit>Sign in</Submit></div>
        <p className="small"><Link href={forgot}>Forgotten your password?</Link></p>
      </ActionForm>
    </AuthShell>
  );
}
