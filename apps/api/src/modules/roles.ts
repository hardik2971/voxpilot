import { Router, type Request, type Response } from 'express';
import { and, eq, isNull, sql } from 'drizzle-orm';
import {
  customRoleSchema,
  duplicateRoleSchema,
  effectivePermissions,
  memberOverridesSchema,
  NON_DELEGABLE_PERMISSIONS,
  OWNER_ONLY_POWERS,
  PERMISSIONS,
  permissionCatalog,
  ROLE_DESCRIPTIONS,
  ROLE_LABELS,
  ROLES_MANAGE_PERMISSION,
  sanitizePermissions,
  systemRolePermissions,
  TENANT_ROLES,
  updateCustomRoleSchema,
  type Permission,
  type RoleSummary,
  type TenantRole,
} from '@voxpilot/shared';
import { db } from '../db/client';
import { invitations, tenantMembers, tenantRoles } from '../db/schema';
import { AppError, badRequest, conflict, forbidden, notFound } from '../lib/errors';
import { requirePermission, tid } from '../middleware/auth';
import { guardUuidParams } from '../middleware/params';
import { parse } from '../middleware/http';
import { audit } from '../services/audit';
import { loadMemberAccessById, loadTenantAccess } from '../services/permissions';

/**
 * Custom roles + per-member permission overrides (mounted inside tenantsRouter, so requireTenant applies).
 *
 * Safety rules enforced here:
 *  - managing roles/overrides needs `roles.manage` (owners always; grantable to others);
 *  - no privilege escalation: any permission newly added to a role/member must be held by the actor;
 *  - owner-only powers can never be put into a custom role or granted; overrides never apply to owners;
 *  - no self-lockout: the actor cannot remove `roles.manage` from themselves via their role or overrides;
 *  - every change is audit-logged; effects are immediate because permissions are resolved per request.
 */
export const rolesRouter = Router();
guardUuidParams(rolesRouter, ['roleId', 'memberId']);

const MAX_CUSTOM_ROLES = 50;

// ---------------------------------------------------------------- helpers (also used by tenants.ts)

/** Validates a permission list: unknown keys → 400, owner-only powers → 403. Returns catalog-ordered keys. */
export function validatePermissionList(list: readonly string[]): Permission[] {
  const ownerOnly = list.filter((p) => NON_DELEGABLE_PERMISSIONS.includes(p));
  if (ownerOnly.length) throw new AppError(403, 'owner_only', `Owner-only powers cannot be delegated: ${ownerOnly.join(', ')}`);
  const unknown = list.filter((p) => !(PERMISSIONS as readonly string[]).includes(p));
  if (unknown.length) throw badRequest(`Unknown permissions: ${unknown.join(', ')}`);
  return sanitizePermissions(list);
}

/** Throws when `after` adds permissions (relative to `before`) that the acting user does not hold. */
export function assertNoEscalation(req: Request, before: readonly string[], after: readonly string[]) {
  const actor = req.auth!.permissions;
  const had = new Set(before);
  const escalated = after.filter((p) => !had.has(p) && !actor.has(p as Permission));
  if (escalated.length) {
    throw new AppError(403, 'privilege_escalation', `You cannot grant permissions you do not hold yourself: ${escalated.join(', ')}`, { permissions: escalated });
  }
}

/** Throws when the acting user would lose role management through this change. */
export function assertNoSelfLockout(req: Request, memberId: string, after: readonly string[]) {
  const a = req.auth!;
  if (a.memberId !== memberId) return;
  if (a.permissions.has(ROLES_MANAGE_PERMISSION) && !after.includes(ROLES_MANAGE_PERMISSION)) {
    throw new AppError(400, 'self_lockout', 'This change would remove your own ability to manage roles. Ask another owner to make it.');
  }
}

export interface RoleTarget {
  role: TenantRole | 'custom';
  customRoleId: string | null;
  name: string;
  permissions: Permission[];
}

/** Resolves `{ role }` (built-in) or `{ customRoleId }` (this workspace only) into a role target. */
export async function resolveRoleTarget(tenantId: string, input: { role?: string | null; customRoleId?: string | null }): Promise<RoleTarget> {
  if (input.customRoleId) {
    const [r] = await db.select().from(tenantRoles).where(and(eq(tenantRoles.id, input.customRoleId), eq(tenantRoles.tenantId, tenantId)));
    if (!r) throw notFound('Role');
    return { role: 'custom', customRoleId: r.id, name: r.name, permissions: sanitizePermissions(r.permissions) };
  }
  const role = input.role as TenantRole;
  if (!role || !(TENANT_ROLES as readonly string[]).includes(role)) throw badRequest('Choose a role');
  return { role, customRoleId: null, name: ROLE_LABELS[role], permissions: systemRolePermissions(role) };
}

/** Parses a `reassignTo` value: a built-in role key or a custom role uuid. */
function parseRoleRef(value: unknown): { role?: string; customRoleId?: string } | null {
  if (typeof value !== 'string' || !value) return null;
  if ((TENANT_ROLES as readonly string[]).includes(value)) return { role: value };
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) return { customRoleId: value };
  throw badRequest('reassignTo must be a built-in role key or a custom role id');
}

async function memberCounts(tenantId: string) {
  const rows = await db
    .select({ role: tenantMembers.role, customRoleId: tenantMembers.customRoleId, n: sql<number>`count(*)::int` })
    .from(tenantMembers)
    .where(and(eq(tenantMembers.tenantId, tenantId), eq(tenantMembers.status, 'active')))
    .groupBy(tenantMembers.role, tenantMembers.customRoleId);
  const system = new Map<string, number>();
  const custom = new Map<string, number>();
  for (const r of rows) {
    if (r.role === 'custom' && r.customRoleId) custom.set(r.customRoleId, (custom.get(r.customRoleId) ?? 0) + r.n);
    else system.set(r.role, (system.get(r.role) ?? 0) + r.n);
  }
  return { system, custom };
}

function customSummary(r: typeof tenantRoles.$inferSelect, memberCount: number): RoleSummary {
  return {
    id: r.id,
    key: r.id,
    system: false,
    name: r.name,
    description: r.description,
    permissions: sanitizePermissions(r.permissions),
    basedOn: r.basedOn,
    memberCount,
    editable: true,
    updatedAt: r.updatedAt.toISOString(),
  };
}

async function getRole(req: Request) {
  const [r] = await db.select().from(tenantRoles).where(and(eq(tenantRoles.id, String(req.params.roleId)), eq(tenantRoles.tenantId, tid(req))));
  if (!r) throw notFound('Role');
  return r;
}

async function assertNameFree(tenantId: string, name: string, exceptId?: string) {
  const lower = name.trim().toLowerCase();
  if (Object.values(ROLE_LABELS).some((l) => l.toLowerCase() === lower) || (TENANT_ROLES as readonly string[]).includes(lower)) {
    throw conflict('That name is used by a built-in role');
  }
  const [hit] = await db
    .select({ id: tenantRoles.id })
    .from(tenantRoles)
    .where(and(eq(tenantRoles.tenantId, tenantId), sql`lower(${tenantRoles.name}) = ${lower}`, exceptId ? sql`${tenantRoles.id} <> ${exceptId}` : undefined));
  if (hit) throw conflict('A role with that name already exists');
}

// ---------------------------------------------------------------- catalog & current user

/** The caller's own effective permissions (used by the web app to refresh menus without re-login). */
rolesRouter.get('/tenants/current/my-permissions', (req, res) => {
  const a = req.auth!;
  res.json({ role: a.role, customRoleId: a.customRoleId ?? null, roleName: a.roleName ?? a.role, permissions: [...a.permissions] });
});

rolesRouter.get('/tenants/current/permission-catalog', requirePermission('members.view'), (_req, res) => {
  res.json({ groups: permissionCatalog(), ownerOnly: OWNER_ONLY_POWERS });
});

// ---------------------------------------------------------------- roles CRUD

rolesRouter.get('/tenants/current/roles', requirePermission('members.view'), async (req, res) => {
  const tenantId = tid(req);
  const [counts, custom] = await Promise.all([memberCounts(tenantId), db.select().from(tenantRoles).where(eq(tenantRoles.tenantId, tenantId)).orderBy(tenantRoles.name)]);
  const system: RoleSummary[] = TENANT_ROLES.map((r) => ({
    id: r,
    key: r,
    system: true,
    name: ROLE_LABELS[r],
    description: ROLE_DESCRIPTIONS[r],
    permissions: systemRolePermissions(r),
    memberCount: counts.system.get(r) ?? 0,
    editable: false,
  }));
  res.json({
    system,
    custom: custom.map((r) => customSummary(r, counts.custom.get(r.id) ?? 0)),
    catalog: permissionCatalog(),
    ownerOnly: OWNER_ONLY_POWERS,
    canManage: req.auth!.permissions.has(ROLES_MANAGE_PERMISSION),
  });
});

rolesRouter.get('/tenants/current/roles/:roleId', requirePermission('members.view'), async (req, res) => {
  const r = await getRole(req);
  const counts = await memberCounts(tid(req));
  res.json(customSummary(r, counts.custom.get(r.id) ?? 0));
});

rolesRouter.post('/tenants/current/roles', requirePermission(ROLES_MANAGE_PERMISSION), async (req, res) => {
  const input = parse(customRoleSchema, req.body);
  const tenantId = tid(req);
  const [{ n } = { n: 0 }] = await db.select({ n: sql<number>`count(*)::int` }).from(tenantRoles).where(eq(tenantRoles.tenantId, tenantId));
  if (n >= MAX_CUSTOM_ROLES) throw badRequest(`A workspace can have at most ${MAX_CUSTOM_ROLES} custom roles`);
  const permissions = input.permissions ? validatePermissionList(input.permissions) : sanitizePermissions(input.basedOn ? systemRolePermissions(input.basedOn) : []);
  assertNoEscalation(req, [], permissions);
  await assertNameFree(tenantId, input.name);
  const [r] = await db
    .insert(tenantRoles)
    .values({ tenantId, name: input.name, description: input.description ?? '', permissions, basedOn: input.basedOn ?? null, createdBy: req.auth!.userId })
    .returning();
  await audit(req, 'roles.created', { type: 'role', id: r!.id }, { name: r!.name, basedOn: r!.basedOn, permissions });
  res.status(201).json(customSummary(r!, 0));
});

rolesRouter.patch('/tenants/current/roles/:roleId', requirePermission(ROLES_MANAGE_PERMISSION), async (req, res) => {
  const input = parse(updateCustomRoleSchema, req.body);
  const r = await getRole(req);
  const before = sanitizePermissions(r.permissions);
  const permissions = input.permissions ? validatePermissionList(input.permissions) : before;
  assertNoEscalation(req, before, permissions);
  // Self-lockout: the actor holds this role.
  const a = req.auth!;
  if (a.customRoleId === r.id && a.memberId) {
    const me = await loadMemberAccessById(tid(req), a.memberId);
    if (me) assertNoSelfLockout(req, me.memberId, effectivePermissions(permissions, me.grants, me.revokes));
  }
  if (input.name && input.name.toLowerCase() !== r.name.toLowerCase()) await assertNameFree(tid(req), input.name, r.id);
  const [updated] = await db
    .update(tenantRoles)
    .set({ ...(input.name ? { name: input.name } : {}), ...(input.description !== undefined ? { description: input.description } : {}), permissions, updatedAt: new Date() })
    .where(eq(tenantRoles.id, r.id))
    .returning();
  const added = permissions.filter((p) => !before.includes(p));
  const removed = before.filter((p) => !permissions.includes(p));
  await audit(req, 'roles.updated', { type: 'role', id: r.id }, { name: updated!.name, ...(input.name && input.name !== r.name ? { renamedFrom: r.name } : {}), added, removed });
  const counts = await memberCounts(tid(req));
  res.json(customSummary(updated!, counts.custom.get(r.id) ?? 0));
});

rolesRouter.post('/tenants/current/roles/:roleId/duplicate', requirePermission(ROLES_MANAGE_PERMISSION), async (req, res) => {
  const input = parse(duplicateRoleSchema, req.body ?? {});
  const r = await getRole(req);
  const tenantId = tid(req);
  let name = input.name ?? `${r.name} (copy)`;
  if (!input.name) {
    for (let i = 2; i < 50; i++) {
      const [hit] = await db.select({ id: tenantRoles.id }).from(tenantRoles).where(and(eq(tenantRoles.tenantId, tenantId), sql`lower(${tenantRoles.name}) = ${name.toLowerCase()}`));
      if (!hit) break;
      name = `${r.name} (copy ${i})`;
    }
  }
  const permissions = sanitizePermissions(r.permissions);
  assertNoEscalation(req, [], permissions);
  await assertNameFree(tenantId, name);
  const [copy] = await db.insert(tenantRoles).values({ tenantId, name: name.slice(0, 60), description: r.description, permissions, basedOn: r.basedOn, createdBy: req.auth!.userId }).returning();
  await audit(req, 'roles.duplicated', { type: 'role', id: copy!.id }, { from: r.id, name: copy!.name });
  res.status(201).json(customSummary(copy!, 0));
});

/** Deleting a role in use requires `?reassignTo=<built-in key | custom role id>` (members and pending invitations move there). */
rolesRouter.delete('/tenants/current/roles/:roleId', requirePermission(ROLES_MANAGE_PERMISSION), async (req, res) => {
  const r = await getRole(req);
  const tenantId = tid(req);
  const holders = (await loadTenantAccess(tenantId)).filter((m) => m.customRoleId === r.id);
  const pendingInvites = await db
    .select({ id: invitations.id })
    .from(invitations)
    .where(and(eq(invitations.tenantId, tenantId), eq(invitations.customRoleId, r.id), isNull(invitations.acceptedAt), isNull(invitations.revokedAt)));
  const ref = parseRoleRef(req.query.reassignTo ?? (req.body as any)?.reassignTo);
  if ((holders.length || pendingInvites.length) && !ref) {
    throw new AppError(409, 'role_in_use', `This role is assigned to ${holders.length} member(s) and ${pendingInvites.length} pending invitation(s). Choose a role to reassign them to.`, {
      memberCount: holders.length,
      invitationCount: pendingInvites.length,
    });
  }
  let target: RoleTarget | null = null;
  if (ref && (holders.length || pendingInvites.length)) {
    target = await resolveRoleTarget(tenantId, ref);
    if (target.customRoleId === r.id) throw badRequest('Choose a different role to reassign members to');
    if (target.role === 'owner') throw forbidden('Members cannot be bulk-promoted to owner');
    for (const m of holders) {
      const after = effectivePermissions(target.permissions, m.grants, m.revokes);
      assertNoEscalation(req, m.permissions, after);
      assertNoSelfLockout(req, m.memberId, after);
    }
    assertNoEscalation(req, [], target.permissions);
  }
  await db.transaction(async (tx) => {
    if (target) {
      await tx
        .update(tenantMembers)
        .set({ role: target.role, customRoleId: target.customRoleId, updatedAt: new Date() })
        .where(and(eq(tenantMembers.tenantId, tenantId), eq(tenantMembers.customRoleId, r.id)));
      await tx.update(invitations).set({ role: target.role, customRoleId: target.customRoleId }).where(and(eq(invitations.tenantId, tenantId), eq(invitations.customRoleId, r.id)));
    }
    // Accepted/revoked invitations keep history; the FK nulls their role reference.
    await tx.delete(tenantRoles).where(eq(tenantRoles.id, r.id));
  });
  await audit(req, 'roles.deleted', { type: 'role', id: r.id }, { name: r.name, reassignedMembers: holders.length, reassignedInvitations: pendingInvites.length, reassignTo: target ? (target.customRoleId ?? target.role) : null });
  res.json({ ok: true, reassignedMembers: holders.length, reassignedInvitations: pendingInvites.length });
});

// ---------------------------------------------------------------- per-member overrides

function memberView(m: NonNullable<Awaited<ReturnType<typeof loadMemberAccessById>>>) {
  return { memberId: m.memberId, role: m.role, customRoleId: m.customRoleId, roleName: m.roleName, inherited: m.inherited, grants: m.grants, revokes: m.revokes, effective: m.permissions };
}

rolesRouter.get('/tenants/current/members/:memberId/permissions', requirePermission('members.view'), async (req, res) => {
  const m = await loadMemberAccessById(tid(req), String(req.params.memberId));
  if (!m) throw notFound('Member');
  res.json(memberView(m));
});

/** Replaces a member's overrides (PUT; PATCH is accepted as an alias with the same full-replace semantics). */
rolesRouter.put('/tenants/current/members/:memberId/permissions', requirePermission(ROLES_MANAGE_PERMISSION), (req, res) => setOverrides(req, res));
rolesRouter.patch('/tenants/current/members/:memberId/permissions', requirePermission(ROLES_MANAGE_PERMISSION), (req, res) => setOverrides(req, res));

async function setOverrides(req: Request, res: Response) {
  const input = parse(memberOverridesSchema, req.body);
  const tenantId = tid(req);
  const m = await loadMemberAccessById(tenantId, String(req.params.memberId));
  if (!m) throw notFound('Member');
  if (m.role === 'owner') throw badRequest('Owners always have every permission; overrides do not apply to owners');
  const inherited = m.inherited;
  // Normalise: grants only for permissions not already inherited, revokes only for inherited ones.
  const grants = validatePermissionList(input.grants).filter((p) => !inherited.includes(p));
  const revokes = validatePermissionList(input.revokes).filter((p) => inherited.includes(p) && !grants.includes(p));
  const after = effectivePermissions(inherited, grants, revokes);
  assertNoEscalation(req, m.permissions, after);
  assertNoSelfLockout(req, m.memberId, after);
  await db.update(tenantMembers).set({ permissionGrants: grants, permissionRevokes: revokes, updatedAt: new Date() }).where(eq(tenantMembers.id, m.memberId));
  await audit(req, 'members.permissions_updated', { type: 'member', id: m.memberId }, { from: { grants: m.grants, revokes: m.revokes }, to: { grants, revokes } });
  const fresh = await loadMemberAccessById(tenantId, m.memberId);
  res.json(memberView(fresh!));
}
