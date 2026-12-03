import "server-only";
import type { Role } from "@/db/schema";
import { ROLE_LABEL } from "./access";
import { appUrl } from "./notify";

/** What each role can do, in plain words, for the welcome email. Keep in step with PERMS in access.ts. */
export const ROLE_CAN: Record<Role, string[]> = {
  cto: [
    "raise requisitions (they go straight to the Finance Officer)",
    "review, approve or return requisitions from the Project Coordinator",
    "raise invoice requests and record supplier invoices",
    "propose and authorise changes to posted records together with the Finance Officer",
    "add or deactivate projects, and see every report",
  ],
  project_coordinator: [
    "raise requisitions and invoice requests (they go to the CTO first)",
    "follow your own requests and acquit the funds you received",
  ],
  finance_officer: [
    "approve, reject or return requisitions",
    "issue invoices and credit notes, and record currency conversions",
    "approve acquittals, close months, and authorise historical imports",
    "propose and authorise changes to posted records together with the CTO",
  ],
  finance_clerk: [
    "disburse approved requisitions (cash or bank transfer) with proof of payment",
    "record receipts from clients and allocate them to invoices",
  ],
  partner_viewer: [
    "see the loan book, debtors, requisitions and reports (read-only)",
  ],
  director: [
    "see each JV you are given and the portfolio summary (read-only)",
  ],
};

const FINANCE: Role[] = ["finance_officer", "finance_clerk"];

/** Welcome email with the temporary password, the person's roles and a sign-in link. */
export function welcomeMail(input: { name: string; email: string; temporaryPassword: string; superAdmin: boolean; roles: { jvName: string; jvCode: string; role: Role }[] }) {
  const base = appUrl();
  const link = `${base}/login${input.roles.length === 1 ? `?jv=${input.roles[0].jvCode}` : ""}`;
  const needs2fa = input.superAdmin || input.roles.some((r) => FINANCE.includes(r.role));
  const access = input.superAdmin
    ? ["Super Admin of the Earldeign portal: you manage joint ventures, users and settings. You cannot post or approve transactions."]
    : input.roles.length
      ? input.roles.flatMap((r) => [`${ROLE_LABEL[r.role]} in ${r.jvName}. You can:`, ...ROLE_CAN[r.role].map((c) => `  - ${c}`)])
      : ["No JV access yet. The Super Admin will add it; you can still sign in and set up your account."];
  return {
    to: input.email,
    subject: "Your Earldeign portal account",
    text: [
      `Hello ${input.name},`,
      "",
      "An account has been created for you on the Earldeign portal, where the joint venture's requisitions, invoices, receipts and loan book are kept.",
      "",
      "YOUR ACCESS",
      ...access,
      "",
      "SIGN IN",
      `  Link:               ${link}`,
      `  Email:              ${input.email}`,
      `  Temporary password: ${input.temporaryPassword}`,
      "",
      "At your first sign-in:",
      "  1. Choose your own password. The temporary one stops working once you do.",
      needs2fa
        ? "  2. Set up two-factor sign-in (required for your role). Choose an authenticator app, or a code sent to this email address."
        : "  2. You can add two-factor sign-in later from your account menu (recommended).",
      "",
      "Keep this email private and delete it once you have signed in. Nobody from Earldeign or Bullion will ever ask you for your password or a sign-in code.",
      "If you were not expecting this account, reply to let us know and do not sign in.",
      "",
      "Earldeign Investments (Pvt) Ltd",
    ].join("\n"),
  };
}
