import { redirect } from "next/navigation";
import { requireUser } from "@/lib/session";
import { AuthShell } from "@/components/auth-shell";
import { BackupCodes } from "./backup-codes";

export const metadata = { title: "Backup codes" };

export default async function BackupCodesPage({ searchParams }: { searchParams: Promise<{ new?: string }> }) {
  const u = await requireUser();
  if (!u.totpEnabled) redirect("/account/two-factor");
  const { new: fresh } = await searchParams;
  return (
    <AuthShell title="Backup codes" intro={fresh ? "Two-factor sign-in is on. Last step: make your backup codes, in case you lose your phone or cannot get an email." : "Each code works once, in place of a sign-in code. Making new codes cancels the old ones."}>
      <BackupCodes fresh={Boolean(fresh)} />
    </AuthShell>
  );
}
