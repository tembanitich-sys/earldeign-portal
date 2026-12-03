import { redirect } from "next/navigation";
import { getSession } from "@/lib/session";
import { maskEmail } from "@/services/two-factor";
import { AuthShell } from "@/components/auth-shell";
import { ActionForm, Submit } from "@/components/forms";
import { logoutAction, resendSignInCodeAction, verifyTotpAction } from "../actions";

export const metadata = { title: "Two-factor check" };

export default async function VerifyPage() {
  const s = await getSession();
  if (!s) redirect("/login");
  if (!s.user.totpEnabled || s.session.twoFactorPassed) redirect("/");
  const email = s.user.twoFactorMethod === "email";
  return (
    <AuthShell
      title="Two-factor check"
      intro={email
        ? <>We emailed a 6-digit code to <strong>{maskEmail(s.user.email)}</strong>. Enter it below. It expires in 10 minutes.</>
        : "Open your authenticator app and enter the 6-digit code for Earldeign Portal."}
    >
      <ActionForm action={verifyTotpAction}>
        <div className="field"><label htmlFor="code">Code</label><input id="code" name="code" autoComplete="one-time-code" maxLength={12} required autoFocus /></div>
        <div className="form-actions"><Submit>Continue</Submit></div>
      </ActionForm>
      {email ? (
        <ActionForm action={resendSignInCodeAction}>
          <p className="small muted">No email after a minute? Check the spam folder, then send a new code.</p>
          <Submit variant="secondary" small>Send a new code</Submit>
        </ActionForm>
      ) : null}
      <p className="small muted" style={{ marginTop: 12 }}>
        {email ? "Cannot get the email?" : "Lost your phone?"} Enter one of your backup codes in the same box (like ABCD-EFGH). No backup codes? Ask the Super Admin to reset your two-factor.
      </p>
      <form action={logoutAction}><button className="btn btn-tertiary btn-sm" type="submit">Sign out</button></form>
    </AuthShell>
  );
}
