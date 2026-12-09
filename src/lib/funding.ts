/**
 * How a requisition is funded. Stored values stay "funding_partner" / "jv_income"; people see
 * "Loan" and "JV Income" (owner's wording, 9 Dec 2026: the operating company does not lend to itself).
 */
export type PayFrom = "funding_partner" | "jv_income";
export const FUNDING_LABEL: Record<PayFrom, string> = { funding_partner: "Loan", jv_income: "JV Income" };
export const fundingLabel = (p: string | null | undefined) => FUNDING_LABEL[(p === "jv_income" ? "jv_income" : "funding_partner") as PayFrom];
