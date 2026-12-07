CREATE TABLE "tasks" (
	"id" uuid PRIMARY KEY NOT NULL,
	"title" varchar(120) NOT NULL,
	"completed" boolean DEFAULT false NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	"updated_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "tasks_title_non_blank" CHECK ("tasks"."title" ~ '[^[:space:]]'),
	CONSTRAINT "tasks_updated_at_gte_created_at" CHECK ("tasks"."updated_at" >= "tasks"."created_at")
);
--> statement-breakpoint
CREATE INDEX "tasks_created_at_id_idx" ON "tasks" USING btree ("created_at" DESC NULLS LAST,"id");