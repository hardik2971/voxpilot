-- Custom roles per workspace + per-member permission overrides. Hand-written; statements separated by --> statement-breakpoint
CREATE TABLE IF NOT EXISTS "tenant_roles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"permissions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"based_on" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "tenant_roles" ADD CONSTRAINT "tenant_roles_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "tenant_roles" ADD CONSTRAINT "tenant_roles_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "tenant_roles_name_uq" ON "tenant_roles" USING btree ("tenant_id",lower("name"));
--> statement-breakpoint
ALTER TABLE "tenant_members" ADD COLUMN "custom_role_id" uuid;
--> statement-breakpoint
ALTER TABLE "tenant_members" ADD COLUMN "permission_grants" jsonb DEFAULT '[]'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "tenant_members" ADD COLUMN "permission_revokes" jsonb DEFAULT '[]'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "tenant_members" ADD CONSTRAINT "tenant_members_custom_role_id_tenant_roles_id_fk" FOREIGN KEY ("custom_role_id") REFERENCES "public"."tenant_roles"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tenant_members_custom_role_idx" ON "tenant_members" USING btree ("custom_role_id");
--> statement-breakpoint
ALTER TABLE "invitations" ADD COLUMN "custom_role_id" uuid;
--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_custom_role_id_tenant_roles_id_fk" FOREIGN KEY ("custom_role_id") REFERENCES "public"."tenant_roles"("id") ON DELETE set null ON UPDATE no action;
