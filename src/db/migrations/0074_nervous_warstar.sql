CREATE TABLE "writing_example_imports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"source_url" text,
	"source_title" text NOT NULL,
	"source_provider" varchar(100) NOT NULL,
	"examples" jsonb NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "writing_example_imports" ADD CONSTRAINT "writing_example_imports_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "writing_example_imports_account_idx" ON "writing_example_imports" USING btree ("account_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "writing_example_imports_account_url_uq" ON "writing_example_imports" USING btree ("account_id","source_url");