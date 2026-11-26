/**
 * Custom roles + per-member permission overrides.
 *
 * Built-in roles (TENANT_ROLES / ROLE_PERMISSIONS) stay read-only system roles. Workspaces can add
 * custom roles with any subset of the delegable permission catalog, and adjust individual members
 * with grants/revokes: effective = role permissions + grants − revokes.
 *
 * Everything here is generic over PERMISSIONS so permissions added later by other features get a
 * readable fallback label and group automatically.
 */
import { z } from 'zod';
import { PERMISSIONS, ROLE_LABELS, ROLE_PERMISSIONS, TENANT_ROLES, type Permission, type TenantRole } from './rbac';

/** Permission that allows managing custom roles and member overrides (owners always hold it). */
export const ROLES_MANAGE_PERMISSION = 'roles.manage' as Permission;

/**
 * Owner-only powers. These are enforced by `role === 'owner'` checks and can never be placed into a
 * custom role or granted as an override. If any of these keys is ever added to PERMISSIONS it is
 * automatically non-delegable.
 */
export const OWNER_ONLY_POWERS = [
  { key: 'billing.ownership', label: 'Billing ownership', description: 'Own the subscription and payment relationship for the workspace.' },
  { key: 'workspace.delete', label: 'Delete workspace', description: 'Close or delete the workspace and all of its data.' },
  { key: 'ownership.transfer', label: 'Transfer ownership', description: 'Promote members to owner or demote owners.' },
] as const;
export const NON_DELEGABLE_PERMISSIONS: readonly string[] = OWNER_ONLY_POWERS.map((p) => p.key);

export function isDelegablePermission(p: string): p is Permission {
  return (PERMISSIONS as readonly string[]).includes(p) && !NON_DELEGABLE_PERMISSIONS.includes(p);
}

/** Built-in roles that can be used as a template / assigned (owner is assignable only by owners). */
export const SYSTEM_ROLE_KEYS = TENANT_ROLES;

const GROUPS: Record<string, string> = {
  dashboard: 'Workspace',
  tenant: 'Workspace',
  members: 'Team & access',
  roles: 'Team & access',
  team: 'Team & access',
  audit: 'Team & access',
  billing: 'Billing',
  agents: 'Agents & knowledge',
  knowledge: 'Agents & knowledge',
  voices: 'Agents & knowledge',
  contacts: 'Contacts & leads',
  leads: 'Contacts & leads',
  appointments: 'Contacts & leads',
  campaigns: 'Campaigns',
  calls: 'Calls',
  analytics: 'Analytics',
  reports: 'Analytics',
  numbers: 'Phone numbers',
  integrations: 'Integrations',
  workflows: 'Integrations',
  widgets: 'Integrations',
  compliance: 'Compliance',
  forms: 'Forms',
  messaging: 'Messaging',
};

/** Preferred display order of groups; unknown groups are appended alphabetically. */
export const PERMISSION_GROUP_ORDER = ['Workspace', 'Team & access', 'Agents & knowledge', 'Contacts & leads', 'Campaigns', 'Calls', 'Analytics', 'Phone numbers', 'Messaging', 'Forms', 'Integrations', 'Compliance', 'Billing'];

const INFO: Partial<Record<string, { label: string; description: string }>> = {
  'dashboard.view': { label: 'View dashboard', description: 'See the workspace dashboard and onboarding checklist.' },
  'tenant.manage': { label: 'Manage workspace settings', description: 'Edit workspace name, timezone, locale and general settings.' },
  'members.view': { label: 'View team', description: 'See members, roles and pending invitations.' },
  'members.manage': { label: 'Manage team', description: 'Invite, remove and change roles of members.' },
  'roles.manage': { label: 'Manage roles & permissions', description: 'Create custom roles and adjust permissions of individual members.' },
  'billing.view': { label: 'View billing', description: 'See plan, usage, credits and invoices.' },
  'billing.manage': { label: 'Manage billing', description: 'Change plan, buy credits and update payment methods.' },
  'agents.view': { label: 'View agents', description: 'See AI agents, versions and test results.' },
  'agents.manage': { label: 'Manage agents', description: 'Create, edit, publish and delete AI agents.' },
  'knowledge.view': { label: 'View knowledge', description: 'See knowledge bases and their sources.' },
  'knowledge.manage': { label: 'Manage knowledge', description: 'Upload documents, add URLs and delete knowledge sources.' },
  'contacts.view': { label: 'View contacts', description: 'See contacts, lists and the do-not-call list.' },
  'contacts.manage': { label: 'Manage contacts', description: 'Create, import, edit and delete contacts.' },
  'contacts.export': { label: 'Export contacts', description: 'Download contact lists as CSV.' },
  'leads.view': { label: 'View leads', description: 'See the lead pipeline, appointments and tasks.' },
  'leads.manage': { label: 'Manage leads', description: 'Move leads between stages, assign owners and book appointments.' },
  'campaigns.view': { label: 'View campaigns', description: 'See campaigns, recipients and live status.' },
  'campaigns.manage': { label: 'Manage campaigns', description: 'Create, launch, pause and cancel campaigns; place test calls.' },
  'calls.view': { label: 'View calls', description: 'See the call log and call outcomes.' },
  'calls.transcripts': { label: 'Read transcripts', description: 'Read call transcripts, summaries and AI insights.' },
  'calls.recordings': { label: 'Play recordings', description: 'Listen to and download call recordings.' },
  'calls.export': { label: 'Export calls', description: 'Download call logs as CSV.' },
  'analytics.view': { label: 'View analytics', description: 'See analytics dashboards and reports.' },
  'numbers.view': { label: 'View phone numbers', description: 'See the workspace phone numbers.' },
  'numbers.manage': { label: 'Manage phone numbers', description: 'Buy, release and configure phone numbers.' },
  'integrations.view': { label: 'View integrations', description: 'See connected providers, webhooks and API keys.' },
  'integrations.manage': { label: 'Manage integrations', description: 'Connect providers, manage webhooks and API keys.' },
  'workflows.manage': { label: 'Manage workflows', description: 'Create and edit automation workflows.' },
  'compliance.manage': { label: 'Manage compliance', description: 'Edit consent, calling hours, recording policy and verification.' },
  'audit.view': { label: 'View audit log', description: 'Read the workspace audit trail.' },
  'forms.view': { label: 'View forms', description: 'See forms and their submissions.' },
  'forms.manage': { label: 'Manage forms', description: 'Create, edit and delete forms.' },
  'messaging.view': { label: 'View messages', description: 'See WhatsApp conversations and templates.' },
  'messaging.send': { label: 'Send messages', description: 'Send WhatsApp messages and manage templates.' },
  'widgets.manage': { label: 'Manage widgets', description: 'Create and configure website voice widgets.' },
  'voices.clone': { label: 'Clone voices', description: 'Create, rename and delete cloned voices (consent attestation required).' },
};

const titleCase = (s: string) => s.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

export interface PermissionInfo {
  key: string;
  group: string;
  label: string;
  description: string;
  delegable: boolean;
}

/** Readable label/description/group for any permission key (falls back to a generated label). */
export function permissionInfo(key: string): PermissionInfo {
  const parts = key.split('.');
  const area = parts[0] ?? key;
  const action = parts.slice(1).join(' ');
  const known = INFO[key];
  const verb = action === 'view' ? 'View' : action === 'manage' ? 'Manage' : titleCase(action || 'access');
  return {
    key,
    group: GROUPS[area] ?? titleCase(area),
    label: known?.label ?? `${verb} ${titleCase(area).toLowerCase()}`,
    description: known?.description ?? `${verb} access to ${titleCase(area).toLowerCase()}.`,
    delegable: !NON_DELEGABLE_PERMISSIONS.includes(key),
  };
}

/** The full catalog grouped for editors, in display order. */
export function permissionCatalog(perms: readonly string[] = PERMISSIONS): { group: string; permissions: PermissionInfo[] }[] {
  const by = new Map<string, PermissionInfo[]>();
  for (const p of perms) {
    const info = permissionInfo(p);
    if (!by.has(info.group)) by.set(info.group, []);
    by.get(info.group)!.push(info);
  }
  const rank = (g: string) => {
    const i = PERMISSION_GROUP_ORDER.indexOf(g);
    return i === -1 ? PERMISSION_GROUP_ORDER.length : i;
  };
  return [...by.entries()].sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b)).map(([group, permissions]) => ({ group, permissions }));
}

/** Keeps only known, delegable permission keys (deduplicated, catalog order). */
export function sanitizePermissions(perms: readonly string[]): Permission[] {
  const set = new Set(perms);
  return PERMISSIONS.filter((p) => set.has(p) && isDelegablePermission(p));
}

/** effective = base (role) + grants − revokes, restricted to the current catalog. */
export function effectivePermissions(base: readonly string[], grants: readonly string[] = [], revokes: readonly string[] = []): Permission[] {
  const set = new Set<string>(base);
  for (const g of grants) if (isDelegablePermission(g)) set.add(g);
  for (const r of revokes) set.delete(r);
  return PERMISSIONS.filter((p) => set.has(p));
}

/** Permissions of a built-in role, or [] for unknown keys. */
export function systemRolePermissions(role: string | null | undefined): Permission[] {
  return role && (TENANT_ROLES as readonly string[]).includes(role) ? ROLE_PERMISSIONS[role as TenantRole] : [];
}

export function roleDisplayName(role: string | null | undefined, customRoleName?: string | null): string {
  if (role === 'custom') return customRoleName || 'Custom role';
  return role && role in ROLE_LABELS ? ROLE_LABELS[role as TenantRole] : (role ?? '');
}

// ---- Validation schemas

const permissionList = z.array(z.string().max(80)).max(200);

export const customRoleSchema = z.object({
  name: z.string().trim().min(2, 'Name is required').max(60),
  description: z.string().trim().max(300).default(''),
  /** Defaults to the template's permissions when omitted. */
  permissions: permissionList.optional(),
  /** Built-in role used as the starting template. */
  basedOn: z.enum(TENANT_ROLES).optional(),
});
export type CustomRoleInput = z.infer<typeof customRoleSchema>;

export const updateCustomRoleSchema = z.object({
  name: z.string().trim().min(2).max(60).optional(),
  description: z.string().trim().max(300).optional(),
  permissions: permissionList.optional(),
});

export const duplicateRoleSchema = z.object({ name: z.string().trim().min(2).max(60).optional() });

export const memberOverridesSchema = z.object({ grants: permissionList.default([]), revokes: permissionList.default([]) });
export type MemberOverridesInput = z.infer<typeof memberOverridesSchema>;

/** Shapes returned by the roles API (shared with the web app). */
export interface RoleSummary {
  /** Built-in role key or custom role uuid. */
  id: string;
  key: string;
  system: boolean;
  name: string;
  description: string;
  permissions: string[];
  basedOn?: string | null;
  memberCount: number;
  editable: boolean;
  updatedAt?: string;
}

export interface MemberPermissionsView {
  memberId: string;
  role: string;
  customRoleId: string | null;
  roleName: string;
  inherited: string[];
  grants: string[];
  revokes: string[];
  effective: string[];
}
