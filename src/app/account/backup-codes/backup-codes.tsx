"use client";

import { useActionState } from "react";
import { newBackupCodesAction } from "@/app/login/actions";

export function BackupCodes({ fresh }: { fresh: boolean }) {
  const [state, action, pending] = useActionState(newBackupCodesAction, undefined);
  if (state?.codes) {
    return (
      <div>
        <p className="small">Print these or write them down and keep them somewhere safe, away from your phone. They are shown only now.</p>
        <ol className="backup-codes" style={{ columns: 2, fontFamily: "ui-monospace, monospace", fontSize: 16, lineHeight: 1.9, margin: "12px 0 16px", paddingLeft: 24 }}>
          {state.codes.map((c) => <li key={c}>{c}</li>)}
        </ol>
        <div className="form-actions" style={{ display: "flex", gap: 8 }}>
          <button className="btn btn-secondary" type="button" onClick={() => window.print()}>Print</button>
          <a className="btn btn-primary" href="/">I have saved them</a>
        </div>
      </div>
    );
  }
  return (
    <form action={action}>
      {state?.error ? <div className="notice error" role="alert"><div className="body">{state.error}</div></div> : null}
      <div className="form-actions" style={{ display: "flex", gap: 8 }}>
        <button className="btn btn-primary" type="submit" disabled={pending}>{pending ? "Working…" : "Show my backup codes"}</button>
        <a className="btn btn-tertiary" href={fresh ? "/" : "/account/security"}>{fresh ? "Skip for now" : "Cancel"}</a>
      </div>
    </form>
  );
}
