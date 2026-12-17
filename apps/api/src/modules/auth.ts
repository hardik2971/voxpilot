import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import bcrypt from 'bcryptjs';
import { and, asc, eq, gt, isNull } from 'drizzle-orm';
import {
  acceptInvitationSchema,
  changePasswordSchema,
  deleteAccountSchema,
  forgotPasswordSchema,
  loginSchema,
  registerSchema,
  resetPasswordSchema,
  ROLE_PERMISSIONS,
  updateProfileSchema,
  verifyEmailSchema,
  type TenantRole,
} from '@voxpilot/shared';
import { config } from '../config';
import { db } from '../db/client';
import { emailTokens, invitations, plans, sessions, tenantMembers, tenantRoles, tenants, users } from '../db/schema';
import { badRequest, conflict, forbidden, notFound, unauthorized } from '../lib/errors';
import { randomToken, sha256 } from '../lib/crypto';
import { addDays } from '../lib/time';
import { requireAuth, signAccessToken } from '../middleware/auth';
import { parse } from '../middleware/http';
import { audit } from '../services/audit';
import { deleteAccount, planAccountDeletion } from '../services/account-deletion';
import { grantCredits } from '../services/credits';
import { sendEmail } from '../services/email';
import { assertSeatAvailable } from '../services/limits';
import { getSettings } from '../services/settings';
import { loadMemberAccess } from '../services/permissions';
import { defaultCompliance, defaultRecordingPolicy } from './tenant-defaults';

export const authRouter = Router();

const REFRESH_COOKIE = config.cookieName('vp_rt');
const BCRYPT_COST = 12;
const DUMMY_HASH = bcrypt.hashSync(crypto.randomBytes(16).toString('hex'), BCRYPT_COST);

function setRefreshCookie(res: Response, token: string) {
  res.cookie(REFRESH_COOKIE, token, {
    httpOnly: true,
    secure: config.isProd,
    sameSite: 'strict',
    path: '/api/v1/auth',
    maxAge: config.REFRESH_TOKEN_TTL_DAYS * 86_400_000,
  });
}

/** Cookie-authenticated endpoints require a custom header (cannot be sent cross-site without CORS). */
function assertCsrfHeader(req: Request) {
  if (req.get('x-requested-with') !== 'voxpilot') throw forbidden('Missing CSRF header');
}

async function createSession(req: Request, res: Response, userId: string, familyId: string = crypto.randomUUID()) {
  const refresh = randomToken(48);
  const [s] = await db
    .insert(sessions)
    .values({ userId, tokenHash: sha256(refresh), familyId, userAgent: req.get('user-agent')?.slice(0, 300) ?? null, ip: req.ip ?? null, expiresAt: addDays(new Date(), config.REFRESH_TOKEN_TTL_DAYS) })
    .returning();
  setRefreshCookie(res, refresh);
  return s!;
}

async function memberships(userId: string) {
  return db
    .select({ tenantId: tenants.id, name: tenants.name, slug: tenants.slug, status: tenants.status, role: tenantMembers.role })
    .from(tenantMembers)
    .innerJoin(tenants, eq(tenants.id, tenantMembers.tenantId))
    .where(and(eq(tenantMembers.userId, userId), eq(tenantMembers.status, 'active')))
    .orderBy(asc(tenantMembers.createdAt));
}

/** Session payload returned to the web app. */
export async function sessionPayload(userId: string, sessionId: string, preferredTenantId?: string | null) {
  const [user] = await db.select().from(users).where(eq(users.id, userId));
  if (!user) throw unauthorized();
  const ms = await memberships(userId);
  const active = ms.find((m) => m.tenantId === preferredTenantId) ?? ms[0] ?? null;
  const accessToken = signAccessToken({ sub: user.id, tid: active?.tenantId ?? null, sid: sessionId });
  // Effective permissions (custom role + member overrides); the token itself carries no role claims.
  const access = active ? await loadMemberAccess(active.tenantId, user.id) : null;
  return {
    accessToken,
    expiresIn: config.ACCESS_TOKEN_TTL_MIN * 60,
    user: { id: user.id, email: user.email, name: user.name, platformRole: user.platformRole, emailVerified: !!user.emailVerifiedAt, createdAt: user.createdAt },
    tenant: active
      ? { id: active.tenantId, name: active.name, slug: active.slug, status: active.status, role: active.role, roleName: access?.roleName ?? active.role, customRoleId: access?.customRoleId ?? null, permissions: access?.permissions ?? ROLE_PERMISSIONS[active.role as TenantRole] ?? [] }
      : null,
    memberships: ms,
  };
}

async function slugFor(name: string) {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'workspace';
  for (let i = 0; i < 20; i++) {
    const slug = i === 0 ? base : `${base}-${crypto.randomBytes(2).toString('hex')}`;
    const [hit] = await db.select({ id: tenants.id }).from(tenants).where(eq(tenants.slug, slug));
    if (!hit) return slug;
  }
  return `${base}-${Date.now()}`;
}

async function sendVerification(userId: string, email: string, name: string) {
  const token = randomToken(32);
  await db.insert(emailTokens).values({ userId, type: 'verify', tokenHash: sha256(token), expiresAt: addDays(new Date(), 3) });
  await sendEmail(email, 'Verify your VoxPilot email', `Welcome to VoxPilot, ${name.split(' ')[0]}!`, 'Confirm your email address to secure your account and unlock outbound calling.', { label: 'Verify email', url: `${config.APP_URL}/verify-email?token=${token}` });
}

/** Creates a tenant workspace with owner membership, starter plan and trial credits. */
export async function createWorkspace(userId: string, input: { companyName: string; timezone?: string; country?: string }) {
  const settings = await getSettings();
  const [plan] = await db.select().from(plans).where(eq(plans.slug, settings.signup.defaultPlanSlug));
  const [fallbackPlan] = plan ? [plan] : await db.select().from(plans).where(eq(plans.isActive, true)).orderBy(asc(plans.sortOrder)).limit(1);
  const slug = await slugFor(input.companyName);
  return db.transaction(async (tx) => {
    const [tenant] = await tx
      .insert(tenants)
      .values({
        name: input.companyName,
        slug,
        timezone: input.timezone || 'UTC',
        country: input.country || 'US',
        status: 'trial',
        planId: fallbackPlan?.id ?? null,
        trialEndsAt: addDays(new Date(), fallbackPlan?.trialDays || 14),
        compliance: defaultCompliance(input.country || 'US'),
        recordingPolicy: defaultRecordingPolicy(),
      })
      .returning();
    await tx.insert(tenantMembers).values({ tenantId: tenant!.id, userId, role: 'owner' });
    const credits = settings.signup.trialCredits;
    if (credits > 0) await grantCredits(tenant!.id, credits, { description: 'Welcome trial credits', idempotencyKey: `trial:${tenant!.id}`, expiresAt: addDays(new Date(), 30) }, tx);
    return tenant!;
  });
}

authRouter.post('/register', async (req, res) => {
  const settings = await getSettings();
  if (!settings.signup.enabled) throw forbidden('New registrations are currently closed');
  const input = parse(registerSchema, req.body);
  const [existing] = await db.select({ id: users.id }).from(users).where(eq(users.email, input.email));
  if (existing) throw conflict('An account with this email already exists. Try signing in.');
  const passwordHash = await bcrypt.hash(input.password, BCRYPT_COST);
  const [user] = await db.insert(users).values({ email: input.email, name: input.name, passwordHash }).returning();
  const tenant = await createWorkspace(user!.id, input);
  await audit({ userId: user!.id, email: user!.email, tenantId: tenant.id, ip: req.ip }, 'auth.register', { type: 'tenant', id: tenant.id, tenantId: tenant.id });
  await sendVerification(user!.id, user!.email, user!.name);
  const s = await createSession(req, res, user!.id);
  res.status(201).json(await sessionPayload(user!.id, s.id, tenant.id));
});

authRouter.post('/login', async (req, res) => {
  const input = parse(loginSchema, req.body);
  const [user] = await db.select().from(users).where(eq(users.email, input.email));
  if (user?.lockedUntil && user.lockedUntil > new Date()) throw forbidden('Too many failed attempts. Try again in a few minutes or reset your password.');
  // Compare against a dummy hash for unknown emails so response timing does not reveal accounts.
  const ok = await bcrypt.compare(input.password, user?.passwordHash ?? DUMMY_HASH);
  if (!user || !ok) {
    if (user) {
      const fails = user.failedLoginCount + 1;
      await db.update(users).set({ failedLoginCount: fails, lockedUntil: fails >= 8 ? new Date(Date.now() + 15 * 60_000) : null }).where(eq(users.id, user.id));
      await audit({ userId: user.id, email: user.email, ip: req.ip, userAgent: req.get('user-agent') }, 'auth.login_failed', { type: 'user', id: user.id, tenantId: null });
    }
    throw unauthorized('Incorrect email or password');
  }
  if (user.status !== 'active') throw forbidden('This account has been deactivated');
  await db.update(users).set({ failedLoginCount: 0, lockedUntil: null, lastLoginAt: new Date() }).where(eq(users.id, user.id));
  const s = await createSession(req, res, user.id);
  await audit({ userId: user.id, email: user.email, ip: req.ip, userAgent: req.get('user-agent') }, 'auth.login', { type: 'user', id: user.id, tenantId: null });
  res.json(await sessionPayload(user.id, s.id, (req.body as any)?.tenantId));
});

/** Refresh-token rotation with reuse detection: replaying an old token revokes the whole session family. */
authRouter.post('/refresh', async (req, res) => {
  assertCsrfHeader(req);
  const raw = req.cookies?.[REFRESH_COOKIE] as string | undefined;
  if (!raw) throw unauthorized('No session');
  const [s] = await db.select().from(sessions).where(eq(sessions.tokenHash, sha256(raw)));
  if (!s || s.revokedAt || s.expiresAt < new Date()) {
    res.clearCookie(REFRESH_COOKIE, { path: '/api/v1/auth' });
    throw unauthorized('Session expired');
  }
  // Grace window: a token rotated in the last 30s (parallel tabs / concurrent requests) is not treated as theft.
  const inGrace = s.rotatedAt && Date.now() - s.rotatedAt.getTime() < 30_000;
  if (s.rotatedAt && !inGrace) {
    await db.update(sessions).set({ revokedAt: new Date() }).where(and(eq(sessions.familyId, s.familyId), isNull(sessions.revokedAt)));
    await audit({ userId: s.userId, ip: req.ip }, 'auth.refresh_reuse_detected', { type: 'session', id: s.familyId, tenantId: null });
    res.clearCookie(REFRESH_COOKIE, { path: '/api/v1/auth' });
    throw unauthorized('Session was revoked for security. Please sign in again.');
  }
  await db.update(sessions).set({ rotatedAt: new Date(), lastUsedAt: new Date() }).where(eq(sessions.id, s.id));
  const next = await createSession(req, res, s.userId, s.familyId);
  res.json(await sessionPayload(s.userId, next.id, (req.body as any)?.tenantId));
});

authRouter.post('/logout', async (req, res) => {
  assertCsrfHeader(req);
  const raw = req.cookies?.[REFRESH_COOKIE] as string | undefined;
  if (raw) {
    const [s] = await db.select().from(sessions).where(eq(sessions.tokenHash, sha256(raw)));
    if (s) await db.update(sessions).set({ revokedAt: new Date() }).where(eq(sessions.familyId, s.familyId));
  }
  res.clearCookie(REFRESH_COOKIE, { path: '/api/v1/auth' });
  res.json({ ok: true });
});

authRouter.post('/logout-all', requireAuth, async (req, res) => {
  await db.update(sessions).set({ revokedAt: new Date() }).where(and(eq(sessions.userId, req.auth!.userId!), isNull(sessions.revokedAt)));
  await audit(req, 'auth.logout_all', { type: 'user', id: req.auth!.userId });
  res.clearCookie(REFRESH_COOKIE, { path: '/api/v1/auth' });
  res.json({ ok: true });
});

authRouter.get('/sessions', requireAuth, async (req, res) => {
  const rows = await db
    .select({ id: sessions.id, userAgent: sessions.userAgent, ip: sessions.ip, createdAt: sessions.createdAt, lastUsedAt: sessions.lastUsedAt, expiresAt: sessions.expiresAt })
    .from(sessions)
    .where(and(eq(sessions.userId, req.auth!.userId!), isNull(sessions.revokedAt), isNull(sessions.rotatedAt), gt(sessions.expiresAt, new Date())));
  res.json({ items: rows });
});

authRouter.get('/me', requireAuth, async (req, res) => {
  if (!req.auth!.userId) throw unauthorized();
  const header = req.get('authorization')!.slice(7);
  const sid = (JSON.parse(Buffer.from(header.split('.')[1]!, 'base64url').toString()) as { sid: string }).sid;
  res.json(await sessionPayload(req.auth!.userId, sid, req.auth!.tenantId));
});

authRouter.post('/switch-tenant', requireAuth, async (req, res) => {
  const tenantId = String((req.body as any)?.tenantId ?? '');
  const ms = await memberships(req.auth!.userId!);
  if (!ms.some((m) => m.tenantId === tenantId)) throw forbidden('You are not a member of that workspace');
  const header = req.get('authorization')!.slice(7);
  const sid = (JSON.parse(Buffer.from(header.split('.')[1]!, 'base64url').toString()) as { sid: string }).sid;
  res.json(await sessionPayload(req.auth!.userId!, sid, tenantId));
});

authRouter.post('/workspaces', requireAuth, async (req, res) => {
  const name = String((req.body as any)?.companyName ?? '').trim();
  if (name.length < 2) throw badRequest('Enter a workspace name');
  const tenant = await createWorkspace(req.auth!.userId!, { companyName: name, timezone: (req.body as any)?.timezone });
  await audit(req, 'tenant.create', { type: 'tenant', id: tenant.id, tenantId: tenant.id });
  const header = req.get('authorization')!.slice(7);
  const sid = (JSON.parse(Buffer.from(header.split('.')[1]!, 'base64url').toString()) as { sid: string }).sid;
  res.status(201).json(await sessionPayload(req.auth!.userId!, sid, tenant.id));
});

authRouter.post('/forgot-password', async (req, res) => {
  const { email } = parse(forgotPasswordSchema, req.body);
  const [user] = await db.select().from(users).where(eq(users.email, email));
  if (user && user.status === 'active') {
    const token = randomToken(32);
    await db.insert(emailTokens).values({ userId: user.id, type: 'reset', tokenHash: sha256(token), expiresAt: new Date(Date.now() + 60 * 60_000) });
    await sendEmail(user.email, 'Reset your VoxPilot password', 'Reset your password', 'We received a request to reset your password. This link expires in 1 hour. If you did not request it, you can ignore this email.', { label: 'Reset password', url: `${config.APP_URL}/reset-password?token=${token}` });
    await audit({ userId: user.id, email: user.email, ip: req.ip }, 'auth.password_reset_requested', { type: 'user', id: user.id, tenantId: null });
  }
  // Same response whether or not the account exists (no user enumeration).
  res.json({ ok: true, message: 'If an account exists for that email, a reset link is on its way.' });
});

authRouter.post('/reset-password', async (req, res) => {
  const { token, password } = parse(resetPasswordSchema, req.body);
  const [t] = await db.select().from(emailTokens).where(and(eq(emailTokens.tokenHash, sha256(token)), eq(emailTokens.type, 'reset')));
  if (!t || t.usedAt || t.expiresAt < new Date()) throw badRequest('This reset link is invalid or has expired');
  await db.transaction(async (tx) => {
    await tx.update(users).set({ passwordHash: await bcrypt.hash(password, BCRYPT_COST), failedLoginCount: 0, lockedUntil: null, updatedAt: new Date() }).where(eq(users.id, t.userId));
    await tx.update(emailTokens).set({ usedAt: new Date() }).where(eq(emailTokens.id, t.id));
    await tx.update(sessions).set({ revokedAt: new Date() }).where(and(eq(sessions.userId, t.userId), isNull(sessions.revokedAt)));
  });
  await audit({ userId: t.userId, ip: req.ip }, 'auth.password_reset', { type: 'user', id: t.userId, tenantId: null });
  res.json({ ok: true });
});

authRouter.post('/verify-email', async (req, res) => {
  const { token } = parse(verifyEmailSchema, req.body);
  const [t] = await db.select().from(emailTokens).where(and(eq(emailTokens.tokenHash, sha256(token)), eq(emailTokens.type, 'verify')));
  if (!t || t.usedAt || t.expiresAt < new Date()) throw badRequest('This verification link is invalid or has expired');
  await db.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.id, t.userId));
  await db.update(emailTokens).set({ usedAt: new Date() }).where(eq(emailTokens.id, t.id));
  res.json({ ok: true });
});

authRouter.post('/resend-verification', requireAuth, async (req, res) => {
  const [user] = await db.select().from(users).where(eq(users.id, req.auth!.userId!));
  if (user && !user.emailVerifiedAt) await sendVerification(user.id, user.email, user.name);
  res.json({ ok: true });
});

authRouter.post('/change-password', requireAuth, async (req, res) => {
  const input = parse(changePasswordSchema, req.body);
  const [user] = await db.select().from(users).where(eq(users.id, req.auth!.userId!));
  if (!user || !(await bcrypt.compare(input.currentPassword, user.passwordHash))) throw badRequest('Current password is incorrect');
  await db.update(users).set({ passwordHash: await bcrypt.hash(input.newPassword, BCRYPT_COST), updatedAt: new Date() }).where(eq(users.id, user.id));
  await audit(req, 'auth.password_changed', { type: 'user', id: user.id });
  res.json({ ok: true });
});

// ---- Delete my account (self-service; required by Google Play)
/** What deleting the account would do: workspaces that block it, are closed, or are left. */
authRouter.get('/account/deletion', requireAuth, async (req, res) => {
  if (!req.auth!.userId) throw unauthorized();
  const [user] = await db.select({ platformRole: users.platformRole }).from(users).where(eq(users.id, req.auth!.userId));
  res.json({ ...(await planAccountDeletion(req.auth!.userId)), allowed: !user?.platformRole });
});

authRouter.post('/account/delete', requireAuth, async (req, res) => {
  if (!req.auth!.userId || req.auth!.apiKeyId) throw forbidden('Sign in to delete your account');
  const input = parse(deleteAccountSchema, req.body);
  const [user] = await db.select().from(users).where(eq(users.id, req.auth!.userId));
  if (!user || !(await bcrypt.compare(input.password, user.passwordHash))) throw badRequest('Password is incorrect');
  const done = await deleteAccount(user.id, { ip: req.ip });
  res.clearCookie(REFRESH_COOKIE, { path: '/api/v1/auth' });
  res.json({ ok: true, closedWorkspaces: done.close, leftWorkspaces: done.leave, purgeAfter: done.close.length ? done.purgeAfter.toISOString() : null });
});

authRouter.patch('/profile', requireAuth, async (req, res) => {
  const input = parse(updateProfileSchema, req.body);
  await db.update(users).set({ name: input.name, updatedAt: new Date() }).where(eq(users.id, req.auth!.userId!));
  res.json({ ok: true });
});

// ---- Invitations (public lookup + accept)
authRouter.get('/invitations/:token', async (req, res) => {
  const [inv] = await db
    .select({ id: invitations.id, email: invitations.email, role: invitations.role, expiresAt: invitations.expiresAt, acceptedAt: invitations.acceptedAt, revokedAt: invitations.revokedAt, tenantName: tenants.name, customRoleName: tenantRoles.name, customRoleDescription: tenantRoles.description })
    .from(invitations)
    .innerJoin(tenants, eq(tenants.id, invitations.tenantId))
    .leftJoin(tenantRoles, and(eq(tenantRoles.id, invitations.customRoleId), eq(tenantRoles.tenantId, invitations.tenantId)))
    .where(eq(invitations.tokenHash, sha256(String(req.params.token))));
  if (!inv || inv.acceptedAt || inv.revokedAt || inv.expiresAt < new Date()) throw notFound('Invitation');
  const [existing] = await db.select({ id: users.id }).from(users).where(eq(users.email, inv.email));
  res.json({ email: inv.email, role: inv.role, roleName: inv.customRoleName ?? null, roleDescription: inv.customRoleDescription ?? null, tenantName: inv.tenantName, accountExists: !!existing });
});

authRouter.post('/invitations/accept', async (req, res) => {
  const input = parse(acceptInvitationSchema, req.body);
  const [inv] = await db.select().from(invitations).where(eq(invitations.tokenHash, sha256(input.token)));
  if (!inv || inv.acceptedAt || inv.revokedAt || inv.expiresAt < new Date()) throw badRequest('This invitation is invalid or has expired');
  let [user] = await db.select().from(users).where(eq(users.email, inv.email));
  // Seats can fill up after the invitation was sent; fail before creating an account that could not join.
  await assertSeatAvailable(inv.tenantId, { joiningUserId: user?.id });
  if (!user) {
    if (!input.password || !input.name) throw badRequest('Choose a name and password to create your account');
    [user] = await db
      .insert(users)
      .values({ email: inv.email, name: input.name, passwordHash: await bcrypt.hash(input.password, BCRYPT_COST), emailVerifiedAt: new Date() })
      .returning();
  } else if (input.password) {
    if (!(await bcrypt.compare(input.password, user.passwordHash))) throw unauthorized('Incorrect password for the existing account');
  } else throw badRequest('Enter your password to join this workspace');
  // Custom-role invitations: if the role was deleted meanwhile, fall back to read-only.
  const invRole = inv.role === 'custom' && !inv.customRoleId ? 'readonly' : inv.role;
  const invCustomRoleId = invRole === 'custom' ? inv.customRoleId : null;
  await db.transaction(async (tx) => {
    // Authoritative check: locks the tenant row so two concurrent accepts cannot both take the last seat.
    await assertSeatAvailable(inv.tenantId, { tx, joiningUserId: user!.id });
    await tx
      .insert(tenantMembers)
      .values({ tenantId: inv.tenantId, userId: user!.id, role: invRole, customRoleId: invCustomRoleId })
      .onConflictDoUpdate({ target: [tenantMembers.tenantId, tenantMembers.userId], set: { role: invRole, customRoleId: invCustomRoleId, permissionGrants: [], permissionRevokes: [], status: 'active', updatedAt: new Date() } });
    await tx.update(invitations).set({ acceptedAt: new Date() }).where(eq(invitations.id, inv.id));
  });
  await audit({ userId: user!.id, email: user!.email, ip: req.ip }, 'members.invitation_accepted', { type: 'invitation', id: inv.id, tenantId: inv.tenantId }, { role: inv.role });
  const s = await createSession(req, res, user!.id);
  res.json(await sessionPayload(user!.id, s.id, inv.tenantId));
});
