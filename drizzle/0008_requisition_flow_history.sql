CREATE TABLE "disbursements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"jv_id" uuid NOT NULL,
	"requisition_id" uuid NOT NULL,
	"amount" bigint NOT NULL,
	"disbursed_on" date NOT NULL,
	"method" text NOT NULL,
	"reference" text,
	"recorded_by_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "historical_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"jv_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"payload" jsonb NOT NULL,
	"summary" text NOT NULL,
	"currency" text NOT NULL,
	"amount" bigint NOT NULL,
	"entry_date" date NOT NULL,
	"captured_by_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reviewed_by_id" uuid,
	"reviewed_at" timestamp with time zone,
	"review_note" text,
	"result_type" text,
	"result_id" uuid
);
--> statement-breakpoint
ALTER TABLE "requisitions" ADD COLUMN "checked_by_id" uuid;--> statement-breakpoint
ALTER TABLE "requisitions" ADD COLUMN "checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "requisitions" ADD COLUMN "disbursed_total" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "requisitions" ADD COLUMN "cancelled_remainder" bigint;--> statement-breakpoint
ALTER TABLE "requisitions" ADD COLUMN "remainder_reason" text;--> statement-breakpoint
ALTER TABLE "disbursements" ADD CONSTRAINT "disbursements_jv_id_jvs_id_fk" FOREIGN KEY ("jv_id") REFERENCES "public"."jvs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "disbursements" ADD CONSTRAINT "disbursements_requisition_id_requisitions_id_fk" FOREIGN KEY ("requisition_id") REFERENCES "public"."requisitions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "disbursements" ADD CONSTRAINT "disbursements_recorded_by_id_users_id_fk" FOREIGN KEY ("recorded_by_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "historical_entries" ADD CONSTRAINT "historical_entries_jv_id_jvs_id_fk" FOREIGN KEY ("jv_id") REFERENCES "public"."jvs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "historical_entries" ADD CONSTRAINT "historical_entries_captured_by_id_users_id_fk" FOREIGN KEY ("captured_by_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "historical_entries" ADD CONSTRAINT "historical_entries_reviewed_by_id_users_id_fk" FOREIGN KEY ("reviewed_by_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "disbursements_req" ON "disbursements" USING btree ("requisition_id");--> statement-breakpoint
CREATE INDEX "historical_entries_jv" ON "historical_entries" USING btree ("jv_id","status");--> statement-breakpoint
ALTER TABLE "requisitions" ADD CONSTRAINT "requisitions_checked_by_id_users_id_fk" FOREIGN KEY ("checked_by_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;