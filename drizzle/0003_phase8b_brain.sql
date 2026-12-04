CREATE TABLE "answer_parts" (
	"interview_id" uuid NOT NULL,
	"answer_key" text NOT NULL,
	"part" integer NOT NULL,
	"text" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "answer_parts_interview_id_answer_key_part_pk" PRIMARY KEY("interview_id","answer_key","part"),
	CONSTRAINT "answer_parts_part_check" CHECK ("answer_parts"."part" between 0 and 199),
	CONSTRAINT "answer_parts_text_length" CHECK (char_length("answer_parts"."text") <= 6000),
	CONSTRAINT "answer_parts_key_length" CHECK (char_length("answer_parts"."answer_key") between 8 and 100)
);
--> statement-breakpoint
ALTER TABLE "answer_parts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "interviews" DROP CONSTRAINT "interviews_stage_check";--> statement-breakpoint
ALTER TABLE "interviews" ADD COLUMN "brain_state" jsonb;--> statement-breakpoint
ALTER TABLE "turns" ADD COLUMN "meta" jsonb;--> statement-breakpoint
ALTER TABLE "answer_parts" ADD CONSTRAINT "answer_parts_interview_id_interviews_id_fk" FOREIGN KEY ("interview_id") REFERENCES "public"."interviews"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "answer_parts_created_at_idx" ON "answer_parts" USING btree ("created_at");--> statement-breakpoint
ALTER TABLE "interviews" ADD CONSTRAINT "interviews_stage_check" CHECK ("interviews"."stage" in ('intro', 'core', 'closing'));--> statement-breakpoint
ALTER TABLE "turns" ADD CONSTRAINT "turns_meta_interviewer_only" CHECK ("turns"."meta" is null or "turns"."role" = 'interviewer');