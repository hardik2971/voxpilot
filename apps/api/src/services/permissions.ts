import { and, eq } from 'drizzle-orm';
import { effectivePermissions, roleDisplayName, sanitizePermissions, systemRolePermissions, type Permission } from '@voxpilot/shared';
import { db, type DbOrTx } from '../db/client';
import { tenantMembers, tenantRoles, tenants } from '../db/schema';

/**
 * Central resolver for a member's effective permissions:
 *   effective = (built-in role perms | custom role perms) + grants − revokes
 * Owners always hold the full built-in owner set (overrides never apply to owners).
 * Resolved from the database on every authenticated request (once per request, cached on
 * req.auth), so role/override changes take effect immediately — access tokens carry no role claims.
 */
export interface MemberAccess {
  memberId: string;
  tenantId: string;
  userId: string;
  role: string;
  status: string;
  tenantStatus: string;
  customRoleId: string | null;
  customRoleName: string | null;
  roleName: string;
  /** Permissions inherited from the role. */
  inherited: Permission[];
  grants: string[];
  revokes: string[];
  permissions: Permission[];
}

type Row = {
  memberId: string;
  tenantId: string;
  userId: string;
  role: string;
  status: string;
  tenantStatus: string;
  customRoleId: string | null;
  customRoleName: string | null;
  customRolePermissions: string[] | null;
  grants: string[] | null;
  revokes: string[] | null;
};

/** Role permissions for a (role, custom role permissions) pair. */
export function rolePermissions(role: string, customRolePermissions: readonly string[] | null | undefined): Permission[] {
  if (role === 'custom') return sanitizePermissions(customRolePermissions ?? []);
  return systemRolePermissions(role);
}

/** Pure computation shared by the auth middleware, session payload and the roles API. */
export function computeAccess(r: Row): MemberAccess {
  const inherited = rolePermissions(r.role, r.customRolePermissions);
  const isOwner = r.role === 'owner';
  const grants = isOwner ? [] : (r.grants ?? []);
  const revokes = isOwner ? [] : (r.revokes ?? []);
  return {
    memberId: r.memberId,
    tenantId: r.tenantId,
    userId: r.userId,
    role: r.role,
    status: r.status,
    tenantStatus: r.tenantStatus,
    customRoleId: r.customRoleId,
    customRoleName: r.customRoleName,
    roleName: roleDisplayName(r.role, r.customRoleName),
    inherited,
    grants,
    revokes,
    permissions: effectivePermissions(inherited, grants, revokes),
  };
}

function baseQuery(tx: DbOrTx) {
  return tx
    .select({
      memberId: tenantMembers.id,
      tenantId: tenantMembers.tenantId,
      userId: tenantMembers.userId,
      role: tenantMembers.role,
      status: tenantMembers.status,
      tenantStatus: tenants.status,
      customRoleId: tenantMembers.customRoleId,
      customRoleName: tenantRoles.name,
      customRolePermissions: tenantRoles.permissions,
      grants: tenantMembers.permissionGrants,
      revokes: tenantMembers.permissionRevokes,
    })
    .from(tenantMembers)
    .innerJoin(tenants, eq(tenants.id, tenantMembers.tenantId))
    // Tenant-scoped join: a role id from another workspace never resolves.
    .leftJoin(tenantRoles, and(eq(tenantRoles.id, tenantMembers.customRoleId), eq(tenantRoles.tenantId, tenantMembers.tenantId)));
}

export async function loadMemberAccess(tenantId: string, userId: string, tx: DbOrTx = db): Promise<MemberAccess | null> {
  const [r] = await baseQuery(tx).where(and(eq(tenantMembers.tenantId, tenantId), eq(tenantMembers.userId, userId)));
  return r ? computeAccess(r) : null;
}

export async function loadMemberAccessById(tenantId: string, memberId: string, tx: DbOrTx = db): Promise<MemberAccess | null> {
  const [r] = await baseQuery(tx).where(and(eq(tenantMembers.tenantId, tenantId), eq(tenantMembers.id, memberId)));
  return r ? computeAccess(r) : null;
}

export async function loadTenantAccess(tenantId: string, tx: DbOrTx = db): Promise<MemberAccess[]> {
  const rows = await baseQuery(tx).where(eq(tenantMembers.tenantId, tenantId));
  return rows.map(computeAccess);
}
