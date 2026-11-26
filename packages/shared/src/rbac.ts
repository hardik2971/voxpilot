/**
 * Tenant-scoped RBAC. Deny by default: a role only has the permissions listed here.
 * The API enforces these in middleware and service methods; the web app uses the same
 * matrix purely to hide controls the user cannot use.
 */

export const TENANT_ROLES = [
  'owner',
  'admin',
  'campaign_manager',
  'agent_builder',
  'analyst',
  'billing_manager',
  'readonly',
] as const;
export type TenantRole = (typeof TENANT_ROLES)[number];

export const PLATFORM_ROLES = ['super_admin', 'support'] as const;
export type PlatformRole = (typeof PLATFORM_ROLES)[number];

export const ROLE_LABELS: Record<TenantRole, string> = {
  owner: 'Owner',
  admin: 'Admin',
  campaign_manager: 'Campaign Manager',
  agent_builder: 'Agent Builder',
  analyst: 'Analyst',
  billing_manager: 'Billing Manager',
  readonly: 'Read-only',
};

export const ROLE_DESCRIPTIONS: Record<TenantRole, string> = {
  owner: 'Full control of the workspace, billing, users and integrations.',
  admin: 'Manage users, agents, contacts, campaigns and knowledge bases.',
  campaign_manager: 'Manage contacts, campaigns, schedules, leads and reports.',
  agent_builder: 'Create and edit agents, prompts, voices and knowledge bases.',
  analyst: 'Read dashboards, calls, transcripts and reports.',
  billing_manager: 'View plans, usage, invoices and payment status.',
  readonly: 'Read dashboards, agents and campaigns.',
};

export const PERMISSIONS = [
  'dashboard.view',
  'tenant.manage',
  'members.view',
  'members.manage',
  'billing.view',
  'billing.manage',
  'agents.view',
  'agents.manage',
  'knowledge.view',
  'knowledge.manage',
  'contacts.view',
  'contacts.manage',
  'contacts.export',
  'leads.view',
  'leads.manage',
  'campaigns.view',
  'campaigns.manage',
  'calls.view',
  'calls.transcripts',
  'calls.recordings',
  'calls.export',
  'analytics.view',
  'numbers.view',
  'numbers.manage',
  'integrations.view',
  'integrations.manage',
  'workflows.manage',
  'compliance.manage',
  'audit.view',
  'forms.view',
  'forms.manage',
  'messaging.view',
  'messaging.send',
  'widgets.manage',
  // Create/edit custom roles and per-member permission overrides (owners by default; grantable).
  'roles.manage',
  // Clone voices (ElevenLabs IVC) — requires a consent attestation per clone.
  'voices.clone',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const ALL = [...PERMISSIONS] as Permission[];

export const ROLE_PERMISSIONS: Record<TenantRole, Permission[]> = {
  owner: ALL,
  admin: ALL.filter((p) => p !== 'billing.manage' && p !== 'roles.manage'),
  campaign_manager: [
    'dashboard.view',
    'members.view',
    'agents.view',
    'knowledge.view',
    'contacts.view',
    'contacts.manage',
    'contacts.export',
    'leads.view',
    'leads.manage',
    'campaigns.view',
    'campaigns.manage',
    'calls.view',
    'calls.transcripts',
    'calls.recordings',
    'calls.export',
    'analytics.view',
    'numbers.view',
    'forms.view',
    'forms.manage',
    'messaging.view',
    'messaging.send',
  ],
  agent_builder: [
    'dashboard.view',
    'agents.view',
    'agents.manage',
    'knowledge.view',
    'knowledge.manage',
    'calls.view',
    'calls.transcripts',
    'numbers.view',
    'forms.view',
    'forms.manage',
    'widgets.manage',
    'voices.clone',
  ],
  analyst: [
    'dashboard.view',
    'agents.view',
    'contacts.view',
    'leads.view',
    'campaigns.view',
    'calls.view',
    'calls.transcripts',
    'analytics.view',
    'forms.view',
    'messaging.view',
  ],
  billing_manager: ['dashboard.view', 'billing.view', 'billing.manage', 'members.view'],
  readonly: ['dashboard.view', 'agents.view', 'campaigns.view', 'analytics.view'],
};

export function roleHasPermission(role: TenantRole | null | undefined, permission: Permission): boolean {
  if (!role) return false;
  return ROLE_PERMISSIONS[role]?.includes(permission) ?? false;
}

/** Public API key scopes. */
export const API_SCOPES = [
  'contacts:read',
  'contacts:write',
  'campaigns:read',
  'campaigns:write',
  'calls:read',
  'agents:read',
  'agents:write',
  'calls:write',
  'analytics:read',
  'credits:read',
  'webhooks:read',
  'webhooks:write',
  'forms:read',
  'messages:write',
] as const;
export type ApiScope = (typeof API_SCOPES)[number];

/** Maps an API scope onto the equivalent tenant permission for shared route guards. */
export const SCOPE_TO_PERMISSIONS: Record<ApiScope, Permission[]> = {
  'contacts:read': ['contacts.view', 'leads.view'],
  'contacts:write': ['contacts.view', 'contacts.manage', 'leads.view', 'leads.manage'],
  'campaigns:read': ['campaigns.view'],
  'campaigns:write': ['campaigns.view', 'campaigns.manage'],
  'calls:read': ['calls.view', 'calls.transcripts'],
  'agents:read': ['agents.view'],
  'analytics:read': ['analytics.view', 'dashboard.view'],
  'agents:write': ['agents.view', 'agents.manage'],
  // Placing/hanging up single calls is checked against the scope itself (not campaigns.manage), so a
  // calls:write key cannot create or launch campaigns.
  'calls:write': ['calls.view', 'calls.transcripts'],
  'credits:read': ['billing.view'],
  'webhooks:read': ['integrations.view'],
  'webhooks:write': ['integrations.view', 'integrations.manage'],
  'forms:read': ['forms.view'],
  'messages:write': ['messaging.view', 'messaging.send'],
};

/** Human-readable scope catalogue (grouped read / write) for the API-key UI and the OpenAPI document. */
export const API_SCOPE_INFO: Record<ApiScope, { access: 'read' | 'write'; resource: string; description: string }> = {
  'contacts:read': { access: 'read', resource: 'Contacts', description: 'List and read contacts, leads and the do-not-call list.' },
  'contacts:write': { access: 'write', resource: 'Contacts', description: 'Create and update contacts, leads and do-not-call entries.' },
  'campaigns:read': { access: 'read', resource: 'Campaigns', description: 'List campaigns, recipients, live status and analytics.' },
  'campaigns:write': { access: 'write', resource: 'Campaigns', description: 'Create, edit, launch, pause, resume and cancel campaigns.' },
  'calls:read': { access: 'read', resource: 'Calls', description: 'List calls, call details, transcripts and AI insights.' },
  'calls:write': { access: 'write', resource: 'Calls', description: 'Trigger single outbound calls and hang up live calls.' },
  'agents:read': { access: 'read', resource: 'Agents', description: 'List agents, versions and templates.' },
  'agents:write': { access: 'write', resource: 'Agents', description: 'Create, edit, publish and duplicate agents.' },
  'analytics:read': { access: 'read', resource: 'Analytics', description: 'Read dashboard and analytics metrics.' },
  'credits:read': { access: 'read', resource: 'Credits', description: 'Read the credit balance, usage and credit ledger.' },
  'webhooks:read': { access: 'read', resource: 'Webhooks', description: 'List webhook endpoints and delivery logs.' },
  'webhooks:write': { access: 'write', resource: 'Webhooks', description: 'Create, update, test and delete webhook endpoints; replay deliveries.' },
  'forms:read': { access: 'read', resource: 'Forms', description: 'List forms and read form submissions.' },
  'messages:write': { access: 'write', resource: 'Messages', description: 'Send WhatsApp messages.' },
};

/** Public API key limits (shared by API validation and the web UI). */
export const API_KEY_LIMITS = { rateLimitMin: 10, rateLimitMax: 1000, rateLimitDefault: 100, maxIpRules: 20 } as const;
