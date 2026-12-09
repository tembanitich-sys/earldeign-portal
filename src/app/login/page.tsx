import Link from "next/link";
import { redirect } from "next/navigation";
import { getSession, userJvs } from "@/lib/session";
import { AuthShell } from "@/components/auth-shell";
import { ActionForm, Submit } from "@/components/forms";
import { loginAction, logoutAction } from "./actions";

export const metadata = { title: "Sign in" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ jv?: string; reset?: string; locked?: string }> }) {
  const { jv: rawJv, reset, locked } = await searchParams;
  const jv = rawJv && /^[a-z][a-z0-9-]{1,30}$/.test(rawJv) ? rawJv : undefined;
  const forgot = jv ? `/login/forgot?jv=${jv}` : "/login/forgot";
  const current = await getSession();
  if (current) {
    // Already signed in. Go on only if this account can open the JV in the link; otherwise (e.g. the
    // Super Admin opening a new user's welcome link in the same browser) offer to sign out first.
    const canOpen = !jv || (!current.user.isSuperAdmin && (await userJvs(current.user.id)).some((j) => j.code === jv));
    if (canOpen) redirect(jv ? `/j/${jv}` : "/");
    return (
      <AuthShell jv={jv} title="You are already signed in" intro={<>This browser is signed in as <strong>{current.user.email}</strong>, which cannot open this joint venture. Sign out to sign in with another account.</>}>
        <form action={logoutAction}>
          <input type="hidden" name="jv" value={jv} />
          <div className="form-actions" style={{ display: "flex", gap: 8 }}>
            <button className="btn btn-primary" type="submit">Sign out and continue</button>
            <a className="btn btn-secondary" href="/">Stay signed in</a>
          </div>
        </form>
      </AuthShell>
    );
  }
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
