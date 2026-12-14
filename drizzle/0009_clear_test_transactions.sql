-- One-off, 14 Dec 2026 (DECISIONS.md 30): the owner asked to clear all test transactions from the
-- preview before the Finance Clerk captures the real history by hand. Keeps users, JVs and their
-- settings, logos, bank accounts, projects, categories, budgets, clients, memberships and the audit
-- log. On a new, empty database this does nothing.
ALTER TABLE "ledger_entries" DISABLE TRIGGER "ledger_entries_no_update";
--> statement-breakpoint
ALTER TABLE "ledger_entries" DISABLE TRIGGER "ledger_entries_no_truncate";
--> statement-breakpoint
TRUNCATE "ledger_entries", "income_applications", "receipt_allocations", "credit_notes", "receipts", "invoice_lines", "invoices", "invoice_requests",
  "supplier_payments", "supplier_invoice_lines", "supplier_invoices", "disbursements", "requisition_lines", "requisitions", "conversions",
  "change_requests", "document_events", "historical_entries", "import_batches", "periods", "sequences", "notifications";
--> statement-breakpoint
DELETE FROM "attachments" WHERE "owner_type" IN ('requisition', 'invoice', 'receipt', 'supplier_invoice', 'historical_entry');
--> statement-breakpoint
ALTER TABLE "ledger_entries" ENABLE TRIGGER "ledger_entries_no_update";
--> statement-breakpoint
ALTER TABLE "ledger_entries" ENABLE TRIGGER "ledger_entries_no_truncate";
