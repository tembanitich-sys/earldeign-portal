import type { Role } from "@/db/schema";
import { ROLE_LABEL } from "./access";
import { appUrl } from "./notify";

/** What each role can do, in plain words, for the welcome email. Keep in step with PERMS in access.ts. */
export const ROLE_CAN: Record<Role, string[]> = {
  cto: [
    "raise requisitions (they go to the Finance Clerk's check, then the Finance Officer)",
    "review, forward or return requisitions from the Project Coordinator",
    "confirm the historical records the Finance Clerk captures",
    "raise invoice requests, record supplier invoices and ask for Project Coordinator accounts",
    "propose and authorise changes to posted records together with the Finance Officer",
  ],
  project_coordinator: [
    "raise requisitions and invoice requests (they go to the CTO first)",
    "follow your own requests through to payment",
  ],
  finance_officer: [
    "approve, reject or return requisitions after the Finance Clerk's check, and cancel unpaid balances",
    "issue invoices (current or past) and email them to clients, raise credit notes, and record currency conversions",
    "allocate the receipts the Finance Clerk records to the clients' invoices, writing off short payments where agreed",
    "close months and ask for Finance Clerk accounts",
    "propose and authorise changes to posted records together with the CTO",
  ],
  finance_clerk: [
    "check and acknowledge requisitions before the Finance Officer approves",
    "print approved requisitions for signature (including the CEO), upload the signed copy and record payments, including part payments",
    "record money received from clients (current or past) for the Finance Officer to allocate",
    "capture past payments for the CTO to confirm",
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
