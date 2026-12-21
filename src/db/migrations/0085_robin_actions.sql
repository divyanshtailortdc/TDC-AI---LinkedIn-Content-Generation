CREATE TABLE "agent_actions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"thread_id" uuid,
	"user_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"tool_call_id" varchar(200) NOT NULL,
	"tool_name" varchar(64) NOT NULL,
	"risk" varchar(20) NOT NULL,
	"input" jsonb,
	"status" varchar(20) NOT NULL,
	"approved" boolean,
	"reason" text,
	"result" jsonb,
	"error" text,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_actions_status_check" CHECK ("agent_actions"."status" in ('running', 'done', 'failed', 'declined')),
	CONSTRAINT "agent_actions_risk_check" CHECK ("agent_actions"."risk" in ('write', 'critical'))
);
--> statement-breakpoint
DROP TABLE "agent_approvals" CASCADE;--> statement-breakpoint
ALTER TABLE "agent_threads" ADD COLUMN "picked_idea_ids" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_actions" ADD CONSTRAINT "agent_actions_thread_id_agent_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."agent_threads"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_actions" ADD CONSTRAINT "agent_actions_user_id_auth_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."auth_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_actions" ADD CONSTRAINT "agent_actions_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_actions_account_call_uq" ON "agent_actions" USING btree ("account_id","tool_call_id");--> statement-breakpoint
CREATE INDEX "agent_actions_account_created_idx" ON "agent_actions" USING btree ("account_id","created_at");--> statement-breakpoint
CREATE INDEX "agent_actions_thread_tool_idx" ON "agent_actions" USING btree ("thread_id","tool_name");