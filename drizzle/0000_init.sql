CREATE TABLE "interviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"track_id" text NOT NULL,
	"level" text NOT NULL,
	"status" text DEFAULT 'in_progress' NOT NULL,
	"question_ids" jsonb NOT NULL,
	"current_index" integer DEFAULT 0 NOT NULL,
	"followups_used" integer DEFAULT 0 NOT NULL,
	"resume_claims" jsonb,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"last_activity_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "interviews_level_check" CHECK ("interviews"."level" in ('intern', 'junior', 'mid', 'senior')),
	CONSTRAINT "interviews_status_check" CHECK ("interviews"."status" in ('in_progress', 'paused', 'completed', 'abandoned')),
	CONSTRAINT "interviews_current_index_check" CHECK ("interviews"."current_index" >= 0),
	CONSTRAINT "interviews_followups_used_check" CHECK ("interviews"."followups_used" >= 0),
	CONSTRAINT "interviews_question_ids_array" CHECK (jsonb_typeof("interviews"."question_ids") = 'array')
);
--> statement-breakpoint
ALTER TABLE "interviews" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "overrides" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"interview_id" uuid NOT NULL,
	"question_id" text NOT NULL,
	"criterion" text NOT NULL,
	"original_score" integer NOT NULL,
	"new_score" integer NOT NULL,
	"reason" text NOT NULL,
	"by_email" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "overrides_original_score_check" CHECK ("overrides"."original_score" between 0 and 4),
	CONSTRAINT "overrides_new_score_check" CHECK ("overrides"."new_score" between 0 and 4),
	CONSTRAINT "overrides_reason_length" CHECK (char_length("overrides"."reason") between 1 and 1000),
	CONSTRAINT "overrides_by_email_lowercase" CHECK ("overrides"."by_email" = lower("overrides"."by_email"))
);
--> statement-breakpoint
ALTER TABLE "overrides" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "question_reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"interview_id" uuid NOT NULL,
	"question_id" text NOT NULL,
	"report" jsonb,
	"overall_percent" real,
	"model" text,
	"prompt_version" text,
	"prompt_hash" text,
	"prompt_tokens" integer DEFAULT 0 NOT NULL,
	"completion_tokens" integer DEFAULT 0 NOT NULL,
	"status" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "question_reports_status_check" CHECK ("question_reports"."status" in ('ok', 'pending_retry', 'failed')),
	CONSTRAINT "question_reports_percent_check" CHECK ("question_reports"."overall_percent" is null or ("question_reports"."overall_percent" >= 0 and "question_reports"."overall_percent" <= 100)),
	CONSTRAINT "question_reports_ok_has_report" CHECK ("question_reports"."status" <> 'ok' or "question_reports"."report" is not null),
	CONSTRAINT "question_reports_tokens_check" CHECK ("question_reports"."prompt_tokens" >= 0 and "question_reports"."completion_tokens" >= 0 and "question_reports"."attempts" >= 0)
);
--> statement-breakpoint
ALTER TABLE "question_reports" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "turns" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"seq" bigint GENERATED ALWAYS AS IDENTITY (sequence name "turns_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"interview_id" uuid NOT NULL,
	"question_id" text,
	"role" text NOT NULL,
	"kind" text NOT NULL,
	"text" text NOT NULL,
	"idempotency_key" text,
	"reply_to_turn_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "turns_role_check" CHECK ("turns"."role" in ('interviewer', 'candidate')),
	CONSTRAINT "turns_kind_check" CHECK ("turns"."kind" in ('main', 'followup', 'clarification', 'reask')),
	CONSTRAINT "turns_text_length" CHECK (char_length("turns"."text") <= 10000),
	CONSTRAINT "turns_idempotency_key_check" CHECK ("turns"."idempotency_key" is null or ("turns"."role" = 'candidate' and char_length("turns"."idempotency_key") between 8 and 100))
);
--> statement-breakpoint
ALTER TABLE "turns" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"name" text,
	"image" text,
	"first_login_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_login_at" timestamp with time zone DEFAULT now() NOT NULL,
	"consent_at" timestamp with time zone,
	CONSTRAINT "users_email_lowercase" CHECK ("users"."email" = lower("users"."email")),
	CONSTRAINT "users_email_length" CHECK (char_length("users"."email") between 3 and 320)
);
--> statement-breakpoint
ALTER TABLE "users" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "visits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"anon_id" uuid NOT NULL,
	"path" text NOT NULL,
	"referrer" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "visits_path_length" CHECK (char_length("visits"."path") between 1 and 200),
	CONSTRAINT "visits_referrer_length" CHECK ("visits"."referrer" is null or char_length("visits"."referrer") <= 300)
);
--> statement-breakpoint
ALTER TABLE "visits" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "interviews" ADD CONSTRAINT "interviews_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "overrides" ADD CONSTRAINT "overrides_interview_id_interviews_id_fk" FOREIGN KEY ("interview_id") REFERENCES "public"."interviews"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "question_reports" ADD CONSTRAINT "question_reports_interview_id_interviews_id_fk" FOREIGN KEY ("interview_id") REFERENCES "public"."interviews"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "turns" ADD CONSTRAINT "turns_interview_id_interviews_id_fk" FOREIGN KEY ("interview_id") REFERENCES "public"."interviews"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "turns" ADD CONSTRAINT "turns_reply_to_turn_id_turns_id_fk" FOREIGN KEY ("reply_to_turn_id") REFERENCES "public"."turns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "interviews_user_status_idx" ON "interviews" USING btree ("user_id","status");--> statement-breakpoint
CREATE INDEX "interviews_started_at_idx" ON "interviews" USING btree ("started_at");--> statement-breakpoint
CREATE UNIQUE INDEX "interviews_one_active_per_user" ON "interviews" USING btree ("user_id") WHERE "interviews"."status" in ('in_progress', 'paused');--> statement-breakpoint
CREATE INDEX "overrides_interview_idx" ON "overrides" USING btree ("interview_id","question_id");--> statement-breakpoint
CREATE UNIQUE INDEX "question_reports_interview_question_key" ON "question_reports" USING btree ("interview_id","question_id");--> statement-breakpoint
CREATE INDEX "question_reports_status_idx" ON "question_reports" USING btree ("status");--> statement-breakpoint
CREATE INDEX "turns_interview_seq_idx" ON "turns" USING btree ("interview_id","seq");--> statement-breakpoint
CREATE UNIQUE INDEX "turns_interview_idempotency_key" ON "turns" USING btree ("interview_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "turns_reply_to_key" ON "turns" USING btree ("reply_to_turn_id");--> statement-breakpoint
CREATE UNIQUE INDEX "users_email_key" ON "users" USING btree ("email");--> statement-breakpoint
CREATE INDEX "visits_created_at_idx" ON "visits" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "visits_anon_id_idx" ON "visits" USING btree ("anon_id");