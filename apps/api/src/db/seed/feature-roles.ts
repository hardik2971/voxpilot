import crypto from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { sanitizePermissions } from '@voxpilot/shared';
import { db } from '../client';
import { auditLogs, invitations, tenantMembers, tenantRoles } from '../schema';
import { sha256 } from '../../lib/crypto';
import type { FeatureSeedCtx } from './features';

/**
 * Brightline Solar: one custom role ("Appointment Setter", built from Campaign Manager) with a pending
 * invitation, and Lena (Analyst) with a per-member override (+ recordings, − messaging).
 */
export async function seedRolesDemo(ctx: FeatureSeedCtx): Promise<void> {
  const permissions = sanitizePermissions([
    'dashboard.view',
    'contacts.view',
    'contacts.manage',
    'leads.view',
    'leads.manage',
    'campaigns.view',
    'calls.view',
    'calls.transcripts',
    'messaging.view',
    'messaging.send',
    'forms.view',
  ]);
  const [role] = await db
    .insert(tenantRoles)
    .values({
      tenantId: ctx.tenantId,
      name: 'Appointment Setter',
      description: 'Works the lead pipeline: calls back leads, books appointments and follows up by message. No campaign or agent editing.',
      permissions,
      basedOn: 'campaign_manager',
      createdBy: ctx.owner.id,
      createdAt: ctx.ago(20, 10),
      updatedAt: ctx.ago(6, 15),
    })
    .returning();
  await db.insert(invitations).values({
    tenantId: ctx.tenantId,
    email: 'sam.ortiz@brightline-solar.example.com',
    role: 'custom',
    customRoleId: role!.id,
    tokenHash: sha256(crypto.randomUUID()),
    invitedBy: ctx.owner.id,
    expiresAt: new Date(Date.now() + 6 * 86_400_000),
    createdAt: ctx.ago(1, 9),
  });

  const lena = ctx.team[2];
  if (lena) {
    const [m] = await db
      .update(tenantMembers)
      .set({ permissionGrants: ['calls.recordings'], permissionRevokes: ['messaging.view'] })
      .where(and(eq(tenantMembers.tenantId, ctx.tenantId), eq(tenantMembers.userId, lena.id)))
      .returning();
    if (m) {
      await db.insert(auditLogs).values({
        tenantId: ctx.tenantId,
        actorId: ctx.owner.id,
        actorEmail: ctx.owner.email,
        action: 'members.permissions_updated',
        targetType: 'member',
        targetId: m.id,
        metadata: { from: { grants: [], revokes: [] }, to: { grants: ['calls.recordings'], revokes: ['messaging.view'] } },
        createdAt: ctx.ago(6, 15),
      });
    }
  }
  await db.insert(auditLogs).values({
    tenantId: ctx.tenantId,
    actorId: ctx.owner.id,
    actorEmail: ctx.owner.email,
    action: 'roles.created',
    targetType: 'role',
    targetId: role!.id,
    metadata: { name: role!.name, basedOn: 'campaign_manager', permissions },
    createdAt: ctx.ago(20, 10),
  });
}
