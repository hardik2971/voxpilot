-- voice_audio feature: tenant-owned cloned voices (ambience + realtime-2 settings live in agents.config jsonb). Hand-written; statements separated by --> statement-breakpoint
CREATE TABLE IF NOT EXISTS "voice_clones" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"provider" text DEFAULT 'elevenlabs' NOT NULL,
	"provider_voice_id" text NOT NULL,
	"base_voice_id" text,
	"credential_source" text DEFAULT 'sandbox' NOT NULL,
	"status" text DEFAULT 'ready' NOT NULL,
	"requires_verification" boolean DEFAULT false NOT NULL,
	"samples" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"consent_given_by" text NOT NULL,
	"consent_statement" text NOT NULL,
	"consent_attested_by" uuid,
	"consent_attested_at" timestamp with time zone NOT NULL,
	"consent_ip" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "voice_clones" ADD CONSTRAINT "voice_clones_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voice_clones" ADD CONSTRAINT "voice_clones_consent_attested_by_users_id_fk" FOREIGN KEY ("consent_attested_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voice_clones" ADD CONSTRAINT "voice_clones_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "voice_clones_tenant_idx" ON "voice_clones" USING btree ("tenant_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "voice_clones_provider_voice_uq" ON "voice_clones" USING btree ("provider_voice_id");
