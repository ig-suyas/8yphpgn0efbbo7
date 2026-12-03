ALTER TABLE "interviews" DROP CONSTRAINT "interviews_status_check";--> statement-breakpoint
DROP INDEX "interviews_one_active_per_user";--> statement-breakpoint
ALTER TABLE "interviews" ADD COLUMN "stage" text DEFAULT 'intro' NOT NULL;--> statement-breakpoint
ALTER TABLE "interviews" ADD COLUMN "candidate_profile" jsonb;--> statement-breakpoint
ALTER TABLE "interviews" ADD COLUMN "generated_questions" jsonb;--> statement-breakpoint
ALTER TABLE "interviews" ADD COLUMN "memory_notes" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "turns" ADD COLUMN "signals" jsonb;--> statement-breakpoint
ALTER TABLE "turns" ADD COLUMN "integrity" jsonb;--> statement-breakpoint
-- Phase 4b data steps (hand-added). Rows created before this migration already have core questions,
-- and "paused" no longer exists: such interviews become in_progress, and the lazy idle rule
-- (INACTIVITY_LIMIT_MINUTES) marks them abandoned on the next read.
UPDATE "interviews" SET "stage" = 'core';--> statement-breakpoint
UPDATE "interviews" SET "status" = 'in_progress' WHERE "status" = 'paused';--> statement-breakpoint
CREATE INDEX "interviews_status_activity_idx" ON "interviews" USING btree ("status","last_activity_at");--> statement-breakpoint
CREATE UNIQUE INDEX "interviews_one_active_per_user" ON "interviews" USING btree ("user_id") WHERE "interviews"."status" = 'in_progress';--> statement-breakpoint
ALTER TABLE "interviews" ADD CONSTRAINT "interviews_stage_check" CHECK ("interviews"."stage" in ('intro', 'core'));--> statement-breakpoint
ALTER TABLE "interviews" ADD CONSTRAINT "interviews_memory_notes_object" CHECK (jsonb_typeof("interviews"."memory_notes") = 'object');--> statement-breakpoint
ALTER TABLE "interviews" ADD CONSTRAINT "interviews_status_check" CHECK ("interviews"."status" in ('in_progress', 'completed', 'abandoned'));--> statement-breakpoint
ALTER TABLE "turns" ADD CONSTRAINT "turns_signals_candidate_only" CHECK (("turns"."signals" is null and "turns"."integrity" is null) or "turns"."role" = 'candidate');