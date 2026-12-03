import Link from "next/link";
import { redirect } from "next/navigation";
import QRCode from "qrcode";
import { generateURI } from "otplib";
import { getSession, twoFactorRequired } from "@/lib/session";
import { maskEmail } from "@/services/two-factor";
import { AuthShell } from "@/components/auth-shell";
import { ActionForm, Submit } from "@/components/forms";
import { confirmEmailCodeAction, confirmTotpAction, sendSetupEmailCodeAction, startTotpEnrolment } from "@/app/login/actions";

export const metadata = { title: "Set up two-factor sign-in" };

/**
 * Choose and set up the second step at sign-in: an authenticator app (recommended) or codes by email.
 * Also used to switch method (?switch=1), which asks for the current password.
 */
export default async function TwoFactorPage({ searchParams }: { searchParams: Promise<{ method?: string; switch?: string }> }) {
  const s = await getSession();
  if (!s) redirect("/login");
  if (s.user.mustChangePassword) redirect("/account/password");
  const sp = await searchParams;
  const switching = s.user.totpEnabled;
  if (switching && !s.session.twoFactorPassed) redirect("/login/verify");
  if (switching && !sp.switch) redirect("/account/security");
  const method = sp.method === "email" ? "email" : "totp";
  if (switching && method === s.user.twoFactorMethod) redirect("/account/security");
  const base = switching ? "/account/two-factor?switch=1&" : "/account/two-factor?";
  const required = !switching && (await twoFactorRequired(s.user));
  const intro = switching
    ? `You are switching to ${method === "email" ? "codes by email" : "an authenticator app"}. Your current method keeps working until you finish.`
    : required ? "Your role requires a second step at sign-in. Choose how you want to receive your codes." : "Add a second step at sign-in. Choose how you want to receive your codes.";
  const passwordField = switching
    ? <div className="field"><label htmlFor="password">Current password</label><input id="password" name="password" type="password" autoComplete="current-password" required /></div>
    : null;

  let body: React.ReactNode;
  if (method === "totp") {
    const secret = await startTotpEnrolment();
    const uri = generateURI({ issuer: "Earldeign Portal", label: s.user.email, secret });
    const qr = await QRCode.toDataURL(uri, { margin: 1, width: 200, color: { dark: "#111827", light: "#FFFFFF" } });
    body = (
      <>
        <p className="small">Install Google Authenticator or Microsoft Authenticator on your phone, tap <strong>+</strong>, and scan this code. The app works without data or airtime.</p>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img className="qr" src={qr} alt="QR code for your authenticator app" width={200} height={200} />
        <p className="small muted" style={{ marginTop: 12 }}>Cannot scan? Enter this key manually: <code className="secret">{secret.match(/.{1,4}/g)?.join(" ")}</code></p>
        <ActionForm action={confirmTotpAction}>
          <div className="field"><label htmlFor="code">Code shown in the app</label><input id="code" name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={7} required /></div>
          {passwordField}
          <div className="form-actions"><Submit>{switching ? "Switch to the authenticator app" : "Turn on two-factor"}</Submit></div>
        </ActionForm>
      </>
    );
  } else {
    body = (
      <>
        <p className="small">Each time you sign in, we email a 6-digit code to <strong>{maskEmail(s.user.email)}</strong>. Your phone needs data or Wi-Fi to receive it.</p>
        <div className="notice" role="note"><div className="body small"><strong>Please note:</strong> with email codes you cannot reset a forgotten password yourself. The Super Admin resets it for you. This stops anyone who gets into your mailbox from taking over your account.</div></div>
        <ActionForm action={sendSetupEmailCodeAction}>
          <div style={{ margin: "12px 0 16px" }}><Submit variant="secondary">Email me a code</Submit></div>
        </ActionForm>
        <ActionForm action={confirmEmailCodeAction}>
          <div className="field"><label htmlFor="code">Code from the email</label><input id="code" name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={7} required /></div>
          {passwordField}
          <div className="form-actions"><Submit>{switching ? "Switch to email codes" : "Turn on two-factor"}</Submit></div>
        </ActionForm>
      </>
    );
  }

  return (
    <AuthShell title={switching ? "Change sign-in method" : "Set up two-factor sign-in"} intro={intro}>
      <div className="segmented" role="tablist" style={{ display: "flex", flexWrap: "wrap", gap: 8, margin: "12px 0" }}>
        <Link className={`btn btn-sm ${method === "totp" ? "btn-primary" : "btn-secondary"}`} href={`${base}method=totp`} aria-current={method === "totp"}>Authenticator app (recommended)</Link>
        <Link className={`btn btn-sm ${method === "email" ? "btn-primary" : "btn-secondary"}`} href={`${base}method=email`} aria-current={method === "email"}>Code by email</Link>
      </div>
      {body}
      {switching ? <p className="small" style={{ marginTop: 12 }}><Link href="/account/security">Cancel</Link></p> : null}
    </AuthShell>
  );
}
