import { sql } from 'drizzle-orm';
import {
  boolean,
  customType,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

/**
 * Conventions
 *  - UUID primary keys, created_at / updated_at in UTC (timestamptz).
 *  - Every business-owned row carries tenant_id; tenant context always comes from the session.
 *  - Money: integer minor units + ISO currency. Credits: integers.
 */

export const EMBEDDING_DIMENSIONS = 1536;

const vector = customType<{ data: number[]; driverData: string; config: { dimensions: number } }>({
  dataType(config) {
    return `vector(${config?.dimensions ?? EMBEDDING_DIMENSIONS})`;
  },
  toDriver(value: number[]) {
    return `[${value.join(',')}]`;
  },
  fromDriver(value: string | number[]) {
    if (Array.isArray(value)) return value;
    return String(value)
      .replace(/^\[|\]$/g, '')
      .split(',')
      .map(Number);
  },
});

const id = () => uuid('id').primaryKey().default(sql`gen_random_uuid()`);
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp('updated_at', { withTimezone: true }).notNull().defaultNow();
const tenantRef = () => uuid('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' });

// ---------------------------------------------------------------- Identity

export const users = pgTable(
  'users',
  {
    id: id(),
    email: text('email').notNull(),
    name: text('name').notNull(),
    passwordHash: text('password_hash').notNull(),
    status: text('status').notNull().default('active'), // active | disabled
    platformRole: text('platform_role'), // super_admin | support | null
    emailVerifiedAt: timestamp('email_verified_at', { withTimezone: true }),
    lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
    failedLoginCount: integer('failed_login_count').notNull().default(0),
    lockedUntil: timestamp('locked_until', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('users_email_lower_uq').on(sql`lower(${t.email})`)],
);

export const tenants = pgTable(
  'tenants',
  {
    id: id(),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    timezone: text('timezone').notNull().default('UTC'),
    country: text('country').notNull().default('US'),
    locale: text('locale').notNull().default('en-US'),
    industry: text('industry'),
    website: text('website'),
    status: text('status').notNull().default('trial'),
    planId: uuid('plan_id').references(() => plans.id, { onDelete: 'set null' }),
    trialEndsAt: timestamp('trial_ends_at', { withTimezone: true }),
    compliance: jsonb('compliance').$type<Record<string, unknown>>().notNull().default({}),
    recordingPolicy: jsonb('recording_policy').$type<Record<string, unknown>>().notNull().default({}),
    lowCreditThreshold: integer('low_credit_threshold').notNull().default(100),
    onboarding: jsonb('onboarding').$type<Record<string, boolean>>().notNull().default({}),
    kycStatus: text('kyc_status').notNull().default('none'), // none | submitted | in_review | approved | rejected
    /** Set when the workspace was closed because its last member deleted their account. */
    closedAt: timestamp('closed_at', { withTimezone: true }),
    /** A closed workspace and all its data are erased by the maintenance job after this time (null = never). */
    purgeAfter: timestamp('purge_after', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('tenants_slug_uq').on(t.slug), index('tenants_status_idx').on(t.status)],
);

export const tenantMembers = pgTable(
  'tenant_members',
  {
    id: id(),
    tenantId: tenantRef(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role').notNull(), // built-in TenantRole key, or 'custom' when customRoleId is set
    status: text('status').notNull().default('active'),
    /** Workspace-defined role (role = 'custom'). Deleting a role in use is blocked until members are reassigned. */
    customRoleId: uuid('custom_role_id').references(() => tenantRoles.id, { onDelete: 'restrict' }),
    /** Per-member overrides on top of the role: effective = role perms + grants − revokes. */
    permissionGrants: jsonb('permission_grants').$type<string[]>().notNull().default([]),
    permissionRevokes: jsonb('permission_revokes').$type<string[]>().notNull().default([]),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('tenant_members_uq').on(t.tenantId, t.userId), index('tenant_members_user_idx').on(t.userId), index('tenant_members_custom_role_idx').on(t.customRoleId)],
);

export const invitations = pgTable(
  'invitations',
  {
    id: id(),
    tenantId: tenantRef(),
    email: text('email').notNull(),
    role: text('role').notNull(),
    tokenHash: text('token_hash').notNull(),
    invitedBy: uuid('invited_by').references(() => users.id, { onDelete: 'set null' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    /** Set when inviting into a custom role (role = 'custom'). */
    customRoleId: uuid('custom_role_id').references(() => tenantRoles.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('invitations_token_uq').on(t.tokenHash), index('invitations_tenant_idx').on(t.tenantId)],
);

/** Workspace-defined custom roles (built-in roles live in @voxpilot/shared ROLE_PERMISSIONS). */
export const tenantRoles = pgTable(
  'tenant_roles',
  {
    id: id(),
    tenantId: tenantRef(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    permissions: jsonb('permissions').$type<string[]>().notNull().default([]),
    basedOn: text('based_on'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('tenant_roles_name_uq').on(t.tenantId, sql`lower(${t.name})`)],
);

export const sessions = pgTable(
  'sessions',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    familyId: uuid('family_id').notNull(),
    userAgent: text('user_agent'),
    ip: text('ip'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    rotatedAt: timestamp('rotated_at', { withTimezone: true }),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('sessions_token_uq').on(t.tokenHash), index('sessions_user_idx').on(t.userId), index('sessions_family_idx').on(t.familyId)],
);

export const emailTokens = pgTable(
  'email_tokens',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    type: text('type').notNull(), // verify | reset
    tokenHash: text('token_hash').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('email_tokens_hash_uq').on(t.tokenHash)],
);

export const emailOutbox = pgTable('email_outbox', {
  id: id(),
  to: text('to').notNull(),
  subject: text('subject').notNull(),
  body: text('body').notNull(),
  status: text('status').notNull().default('queued'), // queued | sent | logged | failed
  error: text('error'),
  createdAt: createdAt(),
  sentAt: timestamp('sent_at', { withTimezone: true }),
});

// ---------------------------------------------------------------- Billing

export const plans = pgTable(
  'plans',
  {
    id: id(),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    description: text('description').notNull().default(''),
    priceMonthly: integer('price_monthly').notNull().default(0),
    priceYearly: integer('price_yearly').notNull().default(0),
    currency: text('currency').notNull().default('USD'),
    includedCredits: integer('included_credits').notNull().default(0),
    trialDays: integer('trial_days').notNull().default(0),
    limits: jsonb('limits').$type<Record<string, number>>().notNull().default({}),
    features: jsonb('features').$type<string[]>().notNull().default([]),
    isActive: boolean('is_active').notNull().default(true),
    isPublic: boolean('is_public').notNull().default(true),
    isFeatured: boolean('is_featured').notNull().default(false),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('plans_slug_uq').on(t.slug)],
);

export const creditPackages = pgTable('credit_packages', {
  id: id(),
  name: text('name').notNull(),
  credits: integer('credits').notNull(),
  bonusCredits: integer('bonus_credits').notNull().default(0),
  price: integer('price').notNull(),
  currency: text('currency').notNull().default('USD'),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const subscriptions = pgTable(
  'subscriptions',
  {
    id: id(),
    tenantId: tenantRef(),
    planId: uuid('plan_id')
      .notNull()
      .references(() => plans.id),
    provider: text('provider').notNull(),
    providerRef: text('provider_ref'),
    status: text('status').notNull(), // trialing | active | past_due | canceled | incomplete
    interval: text('interval').notNull().default('month'),
    currentPeriodStart: timestamp('current_period_start', { withTimezone: true }),
    currentPeriodEnd: timestamp('current_period_end', { withTimezone: true }),
    cancelAtPeriodEnd: boolean('cancel_at_period_end').notNull().default(false),
    canceledAt: timestamp('canceled_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('subscriptions_tenant_idx').on(t.tenantId, t.status)],
);

export const payments = pgTable(
  'payments',
  {
    id: id(),
    tenantId: tenantRef(),
    kind: text('kind').notNull(), // subscription | credits
    provider: text('provider').notNull(),
    providerRef: text('provider_ref'),
    checkoutRef: text('checkout_ref'),
    amount: integer('amount').notNull(),
    currency: text('currency').notNull(),
    taxAmount: integer('tax_amount').notNull().default(0),
    status: text('status').notNull().default('pending'), // pending | paid | failed | refunded | chargeback | canceled
    description: text('description').notNull(),
    planId: uuid('plan_id').references(() => plans.id, { onDelete: 'set null' }),
    packageId: uuid('package_id').references(() => creditPackages.id, { onDelete: 'set null' }),
    interval: text('interval'),
    creditsGranted: integer('credits_granted').notNull().default(0),
    invoiceNumber: text('invoice_number'),
    idempotencyKey: text('idempotency_key').notNull(),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('payments_idem_uq').on(t.idempotencyKey),
    index('payments_tenant_idx').on(t.tenantId, t.createdAt),
    index('payments_checkout_idx').on(t.provider, t.checkoutRef),
  ],
);

export const paymentEvents = pgTable(
  'payment_events',
  {
    id: id(),
    provider: text('provider').notNull(),
    providerEventId: text('provider_event_id').notNull(),
    type: text('type').notNull(),
    payload: jsonb('payload').notNull(),
    processedAt: timestamp('processed_at', { withTimezone: true }),
    error: text('error'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('payment_events_uq').on(t.provider, t.providerEventId)],
);

export const creditAccounts = pgTable('credit_accounts', {
  tenantId: uuid('tenant_id')
    .primaryKey()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  available: integer('available').notNull().default(0),
  reserved: integer('reserved').notNull().default(0),
  lifetimeConsumed: integer('lifetime_consumed').notNull().default(0),
  lowBalanceNotifiedAt: timestamp('low_balance_notified_at', { withTimezone: true }),
  updatedAt: updatedAt(),
});

export const creditLedger = pgTable(
  'credit_ledger',
  {
    id: id(),
    tenantId: tenantRef(),
    type: text('type').notNull(),
    amount: integer('amount').notNull(), // signed effect on "available"
    reservedDelta: integer('reserved_delta').notNull().default(0),
    availableAfter: integer('available_after').notNull(),
    referenceType: text('reference_type'),
    referenceId: text('reference_id'),
    description: text('description').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('credit_ledger_idem_uq').on(t.idempotencyKey), index('credit_ledger_tenant_idx').on(t.tenantId, t.createdAt)],
);

// ---------------------------------------------------------------- Providers

export const providerAccounts = pgTable(
  'provider_accounts',
  {
    id: id(),
    tenantId: uuid('tenant_id').references(() => tenants.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(),
    label: text('label').notNull(),
    mode: text('mode').notNull().default('test'),
    encryptedSecret: text('encrypted_secret').notNull(),
    secretHint: text('secret_hint').notNull().default(''),
    publicConfig: jsonb('public_config').$type<Record<string, string>>().notNull().default({}),
    status: text('status').notNull().default('active'), // active | disabled | unhealthy
    isPool: boolean('is_pool').notNull().default(false),
    maxConcurrency: integer('max_concurrency').notNull().default(10),
    currentLoad: integer('current_load').notNull().default(0),
    usageCount: integer('usage_count').notNull().default(0),
    lastHealthCheckAt: timestamp('last_health_check_at', { withTimezone: true }),
    lastHealthStatus: text('last_health_status'),
    lastError: text('last_error'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('provider_accounts_provider_idx').on(t.provider, t.status)],
);

export const providerUsage = pgTable(
  'provider_usage',
  {
    id: id(),
    tenantId: uuid('tenant_id').references(() => tenants.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(),
    usageType: text('usage_type').notNull(), // telephony_minutes | tts_characters | llm_tokens | embedding_tokens
    quantity: real('quantity').notNull(),
    unit: text('unit').notNull(),
    costMinor: integer('cost_minor').notNull().default(0),
    currency: text('currency').notNull().default('USD'),
    callId: uuid('call_id'),
    createdAt: createdAt(),
  },
  (t) => [index('provider_usage_tenant_idx').on(t.tenantId, t.createdAt), index('provider_usage_provider_idx').on(t.provider, t.createdAt)],
);

export const phoneNumbers = pgTable(
  'phone_numbers',
  {
    id: id(),
    provider: text('provider').notNull(),
    numberE164: text('number_e164').notNull(),
    friendlyName: text('friendly_name'),
    country: text('country').notNull(),
    capabilities: jsonb('capabilities').$type<{ voice: boolean; sms: boolean }>().notNull().default({ voice: true, sms: false }),
    status: text('status').notNull().default('available'), // available | assigned | released
    monthlyCostMinor: integer('monthly_cost_minor').notNull().default(0),
    currency: text('currency').notNull().default('USD'),
    tenantId: uuid('tenant_id').references(() => tenants.id, { onDelete: 'set null' }),
    inboundAgentId: uuid('inbound_agent_id'),
    businessHours: jsonb('business_hours').$type<Record<string, unknown> | null>(),
    afterHoursMessage: text('after_hours_message'),
    providerRef: text('provider_ref'),
    regulatoryBundleSid: text('regulatory_bundle_sid'),
    sipTrunkId: uuid('sip_trunk_id'),
    assignedAt: timestamp('assigned_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('phone_numbers_e164_uq').on(t.numberE164), index('phone_numbers_tenant_idx').on(t.tenantId)],
);

// ---------------------------------------------------------------- Agents

export const agents = pgTable(
  'agents',
  {
    id: id(),
    tenantId: tenantRef(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    language: text('language').notNull().default('en-US'),
    timezone: text('timezone').notNull().default('UTC'),
    direction: text('direction').notNull().default('outbound'),
    agentType: text('agent_type').notNull().default('prompt'), // prompt | flow | incoming
    status: text('status').notNull().default('draft'),
    config: jsonb('config').$type<Record<string, any>>().notNull().default({}),
    publishedVersion: integer('published_version'),
    hasUnpublishedChanges: boolean('has_unpublished_changes').notNull().default(true),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('agents_tenant_idx').on(t.tenantId, t.status)],
);

export const agentVersions = pgTable(
  'agent_versions',
  {
    id: id(),
    agentId: uuid('agent_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    tenantId: tenantRef(),
    version: integer('version').notNull(),
    snapshot: jsonb('snapshot').$type<Record<string, any>>().notNull(),
    notes: text('notes').notNull().default(''),
    publishedBy: uuid('published_by').references(() => users.id, { onDelete: 'set null' }),
    publishedAt: timestamp('published_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('agent_versions_uq').on(t.agentId, t.version)],
);

// ---------------------------------------------------------------- Contacts / CRM

export const contacts = pgTable(
  'contacts',
  {
    id: id(),
    tenantId: tenantRef(),
    firstName: text('first_name').notNull().default(''),
    lastName: text('last_name').notNull().default(''),
    phoneE164: text('phone_e164').notNull(),
    email: text('email'),
    company: text('company'),
    tags: jsonb('tags').$type<string[]>().notNull().default([]),
    timezone: text('timezone'),
    country: text('country'),
    customFields: jsonb('custom_fields').$type<Record<string, string>>().notNull().default({}),
    consentStatus: text('consent_status').notNull().default('unknown'),
    consentSource: text('consent_source'),
    consentPurpose: text('consent_purpose'),
    consentEvidence: text('consent_evidence'),
    consentAt: timestamp('consent_at', { withTimezone: true }),
    leadStage: text('lead_stage').notNull().default('new'),
    leadTemperature: text('lead_temperature'),
    leadScore: integer('lead_score'),
    ownerId: uuid('owner_id').references(() => users.id, { onDelete: 'set null' }),
    notes: text('notes'),
    lastCalledAt: timestamp('last_called_at', { withTimezone: true }),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    /** Caller-supplied id from the customer's own system (public API upsert key). */
    externalId: text('external_id'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('contacts_tenant_external_uq').on(t.tenantId, t.externalId).where(sql`external_id IS NOT NULL`),
    uniqueIndex('contacts_tenant_phone_uq').on(t.tenantId, t.phoneE164),
    index('contacts_tenant_created_idx').on(t.tenantId, t.createdAt),
    index('contacts_tenant_stage_idx').on(t.tenantId, t.leadStage),
    index('contacts_phone_idx').on(t.phoneE164),
  ],
);

export const contactImports = pgTable(
  'contact_imports',
  {
    id: id(),
    tenantId: tenantRef(),
    fileName: text('file_name').notNull(),
    status: text('status').notNull().default('completed'),
    mapping: jsonb('mapping').$type<Record<string, string>>().notNull().default({}),
    totals: jsonb('totals').$type<Record<string, number>>().notNull().default({}),
    issues: jsonb('issues').$type<{ row: number; reason: string; value?: string }[]>().notNull().default([]),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    /** dashboard | api — API imports run as background jobs (status queued → processing → completed/failed). */
    source: text('source').notNull().default('dashboard'),
    apiKeyId: uuid('api_key_id'),
    options: jsonb('options').$type<Record<string, unknown>>().notNull().default({}),
    payloadKey: text('payload_key'),
    totalRows: integer('total_rows').notNull().default(0),
    processedRows: integer('processed_rows').notNull().default(0),
    error: text('error'),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index('contact_imports_tenant_idx').on(t.tenantId, t.createdAt)],
);

export const suppressionEntries = pgTable(
  'suppression_entries',
  {
    id: id(),
    tenantId: tenantRef(),
    phoneE164: text('phone_e164').notNull(),
    reason: text('reason').notNull(),
    source: text('source').notNull().default('manual'), // manual | call_outcome | import | workflow | api
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('suppression_tenant_phone_uq').on(t.tenantId, t.phoneE164)],
);

export const appointments = pgTable(
  'appointments',
  {
    id: id(),
    tenantId: tenantRef(),
    contactId: uuid('contact_id')
      .notNull()
      .references(() => contacts.id, { onDelete: 'cascade' }),
    callId: uuid('call_id'),
    campaignId: uuid('campaign_id'),
    title: text('title').notNull(),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    durationMin: integer('duration_min').notNull().default(30),
    status: text('status').notNull().default('scheduled'),
    notes: text('notes').notNull().default(''),
    googleEventId: text('google_event_id'),
    googleCalendarId: text('google_calendar_id'),
    externalUpdatedAt: timestamp('external_updated_at', { withTimezone: true }),
    // ---- Scheduling (0002_scheduling): owning agent + reschedule/cancel audit trail
    agentId: uuid('agent_id').references(() => agents.id, { onDelete: 'set null' }),
    /** Who booked it: "agent:<id>", "user:<id>", "api", "call" (post-call fallback). */
    bookedBy: text('booked_by'),
    /** Start time before the most recent reschedule. */
    rescheduledFrom: timestamp('rescheduled_from', { withTimezone: true }),
    rescheduleCount: integer('reschedule_count').notNull().default(0),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    cancelReason: text('cancel_reason'),
    /** "agent:<id>", "user:<id>", "contact", "api", "google_calendar". */
    cancelledBy: text('cancelled_by'),
    history: jsonb('history').$type<AppointmentHistoryEntry[]>().notNull().default([]),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('appointments_tenant_idx').on(t.tenantId, t.startsAt),
    index('appointments_contact_idx').on(t.tenantId, t.contactId, t.startsAt),
    index('appointments_active_idx').on(t.tenantId, t.startsAt).where(sql`${t.status} <> 'cancelled'`),
  ],
);

/** Audit trail entry on appointments.history (booked / rescheduled / cancelled / updated). */
export interface AppointmentHistoryEntry {
  at: string;
  type: 'booked' | 'rescheduled' | 'cancelled' | 'updated' | 'restored';
  by: string;
  from?: string | null;
  to?: string | null;
  reason?: string | null;
  callId?: string | null;
  forced?: boolean;
}

export const tasks = pgTable(
  'tasks',
  {
    id: id(),
    tenantId: tenantRef(),
    contactId: uuid('contact_id').references(() => contacts.id, { onDelete: 'cascade' }),
    callId: uuid('call_id'),
    type: text('type').notNull().default('follow_up'),
    title: text('title').notNull(),
    dueAt: timestamp('due_at', { withTimezone: true }),
    status: text('status').notNull().default('open'),
    source: text('source').notNull().default('manual'),
    assigneeId: uuid('assignee_id').references(() => users.id, { onDelete: 'set null' }),
    dedupeKey: text('dedupe_key'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('tasks_tenant_idx').on(t.tenantId, t.status), uniqueIndex('tasks_dedupe_uq').on(t.dedupeKey)],
);

// ---------------------------------------------------------------- Campaigns

export const campaigns = pgTable(
  'campaigns',
  {
    id: id(),
    tenantId: tenantRef(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    type: text('type').notNull().default('outbound'),
    goal: text('goal').notNull().default('lead_qualification'),
    agentId: uuid('agent_id').references(() => agents.id, { onDelete: 'set null' }),
    agentVersion: integer('agent_version'),
    phoneNumberId: uuid('phone_number_id').references(() => phoneNumbers.id, { onDelete: 'set null' }),
    timezone: text('timezone').notNull().default('UTC'),
    status: text('status').notNull().default('draft'),
    schedule: jsonb('schedule').$type<Record<string, any>>().notNull().default({}),
    maxConcurrent: integer('max_concurrent').notNull().default(3),
    retry: jsonb('retry').$type<Record<string, any>>().notNull().default({}),
    maxCallDurationSec: integer('max_call_duration_sec').notNull().default(300),
    recordingEnabled: boolean('recording_enabled').notNull().default(true),
    pauseReason: text('pause_reason'),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('campaigns_tenant_status_idx').on(t.tenantId, t.status), index('campaigns_tenant_created_idx').on(t.tenantId, t.createdAt)],
);

export const campaignContacts = pgTable(
  'campaign_contacts',
  {
    id: id(),
    campaignId: uuid('campaign_id')
      .notNull()
      .references(() => campaigns.id, { onDelete: 'cascade' }),
    tenantId: tenantRef(),
    contactId: uuid('contact_id')
      .notNull()
      .references(() => contacts.id, { onDelete: 'cascade' }),
    status: text('status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }),
    lastCallId: uuid('last_call_id'),
    lastOutcome: text('last_outcome'),
    skipReason: text('skip_reason'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('campaign_contacts_uq').on(t.campaignId, t.contactId),
    index('campaign_contacts_status_idx').on(t.campaignId, t.status),
    index('campaign_contacts_next_idx').on(t.status, t.nextAttemptAt),
  ],
);

export const campaignEvents = pgTable(
  'campaign_events',
  {
    id: id(),
    campaignId: uuid('campaign_id')
      .notNull()
      .references(() => campaigns.id, { onDelete: 'cascade' }),
    tenantId: tenantRef(),
    type: text('type').notNull(),
    message: text('message').notNull(),
    data: jsonb('data').$type<Record<string, unknown>>().notNull().default({}),
    actorId: uuid('actor_id'),
    createdAt: createdAt(),
  },
  (t) => [index('campaign_events_campaign_idx').on(t.campaignId, t.createdAt)],
);

// ---------------------------------------------------------------- Calls

export const calls = pgTable(
  'calls',
  {
    id: id(),
    tenantId: tenantRef(),
    campaignId: uuid('campaign_id').references(() => campaigns.id, { onDelete: 'set null' }),
    campaignContactId: uuid('campaign_contact_id'),
    agentId: uuid('agent_id').references(() => agents.id, { onDelete: 'set null' }),
    agentVersion: integer('agent_version'),
    contactId: uuid('contact_id').references(() => contacts.id, { onDelete: 'set null' }),
    direction: text('direction').notNull(), // inbound | outbound
    channel: text('channel').notNull().default('phone'), // phone | widget | sip
    engine: text('engine').notNull().default('pipeline'), // pipeline | openai_realtime | elevenlabs_convai
    widgetId: uuid('widget_id'),
    sipTrunkId: uuid('sip_trunk_id'),
    flowState: jsonb('flow_state').$type<Record<string, any> | null>(),
    isTest: boolean('is_test').notNull().default(false),
    provider: text('provider').notNull(),
    providerCallId: text('provider_call_id'),
    fromNumber: text('from_number'),
    toNumber: text('to_number'),
    status: text('status').notNull().default('queued'),
    disposition: text('disposition'),
    failureCode: text('failure_code'),
    failureReason: text('failure_reason'),
    startedAt: timestamp('started_at', { withTimezone: true }),
    answeredAt: timestamp('answered_at', { withTimezone: true }),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    durationSec: integer('duration_sec').notNull().default(0),
    billableSec: integer('billable_sec').notNull().default(0),
    creditsReserved: integer('credits_reserved').notNull().default(0),
    creditsCharged: integer('credits_charged').notNull().default(0),
    providerCostMinor: integer('provider_cost_minor').notNull().default(0),
    recordingEnabled: boolean('recording_enabled').notNull().default(false),
    recordingConsent: boolean('recording_consent').notNull().default(false),
    conversation: jsonb('conversation').$type<{ speaker: string; text: string; at: number }[]>().notNull().default([]),
    idempotencyKey: text('idempotency_key').notNull(),
    settledAt: timestamp('settled_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('calls_idem_uq').on(t.idempotencyKey),
    uniqueIndex('calls_provider_call_uq').on(t.provider, t.providerCallId),
    index('calls_tenant_created_idx').on(t.tenantId, t.createdAt),
    index('calls_tenant_status_idx').on(t.tenantId, t.status),
    index('calls_campaign_idx').on(t.campaignId, t.status),
    index('calls_contact_idx').on(t.contactId),
  ],
);

export const callEvents = pgTable(
  'call_events',
  {
    id: id(),
    callId: uuid('call_id')
      .notNull()
      .references(() => calls.id, { onDelete: 'cascade' }),
    tenantId: tenantRef(),
    eventType: text('event_type').notNull(),
    dedupeKey: text('dedupe_key').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('call_events_dedupe_uq').on(t.dedupeKey), index('call_events_call_idx').on(t.callId, t.occurredAt)],
);

export const recordings = pgTable(
  'recordings',
  {
    id: id(),
    callId: uuid('call_id')
      .notNull()
      .references(() => calls.id, { onDelete: 'cascade' }),
    tenantId: tenantRef(),
    storageKey: text('storage_key').notNull(),
    providerRecordingId: text('provider_recording_id'),
    source: text('source').notNull(), // provider | simulator
    durationSec: integer('duration_sec').notNull().default(0),
    sizeBytes: integer('size_bytes').notNull().default(0),
    mimeType: text('mime_type').notNull().default('audio/wav'),
    retentionUntil: timestamp('retention_until', { withTimezone: true }),
    legalHold: boolean('legal_hold').notNull().default(false),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    /** Where the object lives: null/local = private disk, platform = platform bucket, tenant = workspace bucket. */
    storageBackend: text('storage_backend'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('recordings_call_uq').on(t.callId)],
);

export const transcripts = pgTable(
  'transcripts',
  {
    id: id(),
    callId: uuid('call_id')
      .notNull()
      .references(() => calls.id, { onDelete: 'cascade' }),
    tenantId: tenantRef(),
    segments: jsonb('segments').$type<{ speaker: string; text: string; startSec: number; endSec: number }[]>().notNull().default([]),
    text: text('text').notNull().default(''),
    language: text('language').notNull().default('en-US'),
    source: text('source').notNull(), // provider_stt | conversation_log | simulator
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('transcripts_call_uq').on(t.callId)],
);

export const callInsights = pgTable(
  'call_insights',
  {
    id: id(),
    callId: uuid('call_id')
      .notNull()
      .references(() => calls.id, { onDelete: 'cascade' }),
    tenantId: tenantRef(),
    summary: text('summary').notNull().default(''),
    sentiment: text('sentiment'),
    sentimentScore: real('sentiment_score'),
    sentimentSource: text('sentiment_source'),
    leadTemperature: text('lead_temperature'),
    leadScore: integer('lead_score'),
    qualified: boolean('qualified').notNull().default(false),
    keywords: jsonb('keywords').$type<string[]>().notNull().default([]),
    extracted: jsonb('extracted').$type<Record<string, unknown>>().notNull().default({}),
    nextAction: text('next_action'),
    model: text('model'),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('call_insights_call_uq').on(t.callId), index('call_insights_tenant_idx').on(t.tenantId, t.leadTemperature)],
);

// ---------------------------------------------------------------- Knowledge

export const knowledgeSources = pgTable(
  'knowledge_sources',
  {
    id: id(),
    tenantId: tenantRef(),
    type: text('type').notNull(),
    name: text('name').notNull(),
    status: text('status').notNull().default('pending'),
    sourceRef: text('source_ref'),
    mimeType: text('mime_type'),
    sizeBytes: integer('size_bytes').notNull().default(0),
    chunkCount: integer('chunk_count').notNull().default(0),
    contentText: text('content_text'),
    error: text('error'),
    embeddingModel: text('embedding_model'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    lastIndexedAt: timestamp('last_indexed_at', { withTimezone: true }),
    /** Website crawl settings (type = website). */
    options: jsonb('options').$type<Record<string, unknown>>().notNull().default({}),
    /** Live crawl progress: { phase, discovered, fetched, indexed, unchanged, failed, skipped }. */
    progress: jsonb('progress').$type<Record<string, unknown>>().notNull().default({}),
    nextRefreshAt: timestamp('next_refresh_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('knowledge_sources_tenant_idx').on(t.tenantId, t.status)],
);

export const knowledgeChunks = pgTable(
  'knowledge_chunks',
  {
    id: id(),
    sourceId: uuid('source_id')
      .notNull()
      .references(() => knowledgeSources.id, { onDelete: 'cascade' }),
    tenantId: tenantRef(),
    chunkIndex: integer('chunk_index').notNull(),
    content: text('content').notNull(),
    tokenCount: integer('token_count').notNull().default(0),
    embedding: vector('embedding', { dimensions: EMBEDDING_DIMENSIONS }),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    /** Website sources: the crawled page this chunk came from (re-crawls replace chunks per page). */
    pageId: uuid('page_id'),
    createdAt: createdAt(),
  },
  (t) => [index('knowledge_chunks_tenant_source_idx').on(t.tenantId, t.sourceId), index('knowledge_chunks_page_idx').on(t.pageId)],
);

// ---------------------------------------------------------------- Automation & integrations

export const domainEvents = pgTable(
  'domain_events',
  {
    id: id(),
    tenantId: uuid('tenant_id').references(() => tenants.id, { onDelete: 'cascade' }),
    type: text('type').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    depth: integer('depth').notNull().default(0),
    dedupeKey: text('dedupe_key'),
    processedAt: timestamp('processed_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index('domain_events_unprocessed_idx').on(t.processedAt, t.createdAt), uniqueIndex('domain_events_dedupe_uq').on(t.dedupeKey)],
);

export const workflows = pgTable(
  'workflows',
  {
    id: id(),
    tenantId: tenantRef(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    trigger: text('trigger').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    version: integer('version').notNull().default(1),
    definition: jsonb('definition').$type<Record<string, any>>().notNull(),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('workflows_tenant_trigger_idx').on(t.tenantId, t.trigger, t.isActive)],
);

export const workflowVersions = pgTable(
  'workflow_versions',
  {
    id: id(),
    workflowId: uuid('workflow_id')
      .notNull()
      .references(() => workflows.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    definition: jsonb('definition').$type<Record<string, any>>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('workflow_versions_uq').on(t.workflowId, t.version)],
);

export const workflowRuns = pgTable(
  'workflow_runs',
  {
    id: id(),
    workflowId: uuid('workflow_id')
      .notNull()
      .references(() => workflows.id, { onDelete: 'cascade' }),
    tenantId: tenantRef(),
    workflowVersion: integer('workflow_version').notNull(),
    eventId: uuid('event_id').notNull(),
    status: text('status').notNull(), // succeeded | failed | skipped
    input: jsonb('input').$type<Record<string, unknown>>().notNull().default({}),
    output: jsonb('output').$type<Record<string, unknown>>().notNull().default({}),
    error: text('error'),
    createdAt: createdAt(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [uniqueIndex('workflow_runs_event_uq').on(t.workflowId, t.eventId), index('workflow_runs_tenant_idx').on(t.tenantId, t.createdAt)],
);

export const webhookEndpoints = pgTable(
  'webhook_endpoints',
  {
    id: id(),
    tenantId: tenantRef(),
    url: text('url').notNull(),
    description: text('description').notNull().default(''),
    encryptedSecret: text('encrypted_secret').notNull(),
    enabledEvents: jsonb('enabled_events').$type<string[]>().notNull().default([]),
    /** Optional narrowing: only deliver events whose data matches these ids (form / flow node / agent). */
    filters: jsonb('filters').$type<{ formIds?: string[]; nodeIds?: string[]; agentIds?: string[] }>().notNull().default({}),
    isActive: boolean('is_active').notNull().default(true),
    failureCount: integer('failure_count').notNull().default(0),
    lastDeliveryAt: timestamp('last_delivery_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('webhook_endpoints_tenant_idx').on(t.tenantId)],
);

export const webhookDeliveries = pgTable(
  'webhook_deliveries',
  {
    id: id(),
    tenantId: tenantRef(),
    endpointId: uuid('endpoint_id')
      .notNull()
      .references(() => webhookEndpoints.id, { onDelete: 'cascade' }),
    eventId: uuid('event_id').notNull(),
    eventType: text('event_type').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    dedupeKey: text('dedupe_key').notNull(),
    status: text('status').notNull().default('pending'), // pending | retrying | succeeded | failed
    attemptCount: integer('attempt_count').notNull().default(0),
    responseStatus: integer('response_status'),
    responseBody: text('response_body'),
    error: text('error'),
    replayOf: uuid('replay_of'),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }),
    lastAttemptAt: timestamp('last_attempt_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('webhook_deliveries_dedupe_uq').on(t.dedupeKey), index('webhook_deliveries_tenant_idx').on(t.tenantId, t.createdAt)],
);

export const apiKeys = pgTable(
  'api_keys',
  {
    id: id(),
    tenantId: tenantRef(),
    name: text('name').notNull(),
    prefix: text('prefix').notNull(),
    keyHash: text('key_hash').notNull(),
    scopes: jsonb('scopes').$type<string[]>().notNull().default([]),
    ipAllowlist: jsonb('ip_allowlist').$type<string[]>().notNull().default([]),
    rateLimitPerMin: integer('rate_limit_per_min').notNull().default(100),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('api_keys_hash_uq').on(t.keyHash), index('api_keys_tenant_idx').on(t.tenantId)],
);

// ---------------------------------------------------------------- Platform

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: id(),
    actorId: uuid('actor_id'),
    actorEmail: text('actor_email'),
    tenantId: uuid('tenant_id'),
    action: text('action').notNull(),
    targetType: text('target_type'),
    targetId: text('target_id'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    ip: text('ip'),
    userAgent: text('user_agent'),
    createdAt: createdAt(),
  },
  (t) => [index('audit_logs_tenant_idx').on(t.tenantId, t.createdAt), index('audit_logs_created_idx').on(t.createdAt), index('audit_logs_action_idx').on(t.action)],
);

export const announcements = pgTable('announcements', {
  id: id(),
  title: text('title').notNull(),
  body: text('body').notNull(),
  level: text('level').notNull().default('info'),
  audience: text('audience').notNull().default('all'),
  startsAt: timestamp('starts_at', { withTimezone: true }),
  endsAt: timestamp('ends_at', { withTimezone: true }),
  createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
});

export const notifications = pgTable(
  'notifications',
  {
    id: id(),
    tenantId: uuid('tenant_id').references(() => tenants.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
    announcementId: uuid('announcement_id').references(() => announcements.id, { onDelete: 'cascade' }),
    type: text('type').notNull(),
    level: text('level').notNull().default('info'),
    title: text('title').notNull(),
    body: text('body').notNull().default(''),
    link: text('link'),
    dedupeKey: text('dedupe_key'),
    readAt: timestamp('read_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index('notifications_tenant_idx').on(t.tenantId, t.createdAt), uniqueIndex('notifications_dedupe_uq').on(t.dedupeKey)],
);

export const platformSettings = pgTable('platform_settings', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
  updatedBy: uuid('updated_by'),
  updatedAt: updatedAt(),
});

export const supportGrants = pgTable(
  'support_grants',
  {
    id: id(),
    adminUserId: uuid('admin_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tenantId: tenantRef(),
    reason: text('reason').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index('support_grants_admin_idx').on(t.adminUserId, t.expiresAt)],
);

export const jobs = pgTable(
  'jobs',
  {
    id: id(),
    queue: text('queue').notNull(),
    name: text('name').notNull(),
    data: jsonb('data').$type<Record<string, any>>().notNull().default({}),
    status: text('status').notNull().default('pending'), // pending | running | completed | failed | dead
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(5),
    runAt: timestamp('run_at', { withTimezone: true }).notNull().defaultNow(),
    lockedAt: timestamp('locked_at', { withTimezone: true }),
    lockedBy: text('locked_by'),
    lastError: text('last_error'),
    dedupeKey: text('dedupe_key'),
    tenantId: uuid('tenant_id'),
    createdAt: createdAt(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (t) => [
    index('jobs_ready_idx').on(t.status, t.runAt),
    index('jobs_queue_idx').on(t.queue, t.status),
    uniqueIndex('jobs_dedupe_uq').on(t.dedupeKey),
  ],
);

export const storedObjects = pgTable(
  'stored_objects',
  {
    key: text('key').notNull(),
    tenantId: uuid('tenant_id'),
    mimeType: text('mime_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.key] })],
);

// ---------------------------------------------------------------- Flow agents

export const flowExecutions = pgTable(
  'flow_executions',
  {
    id: id(),
    tenantId: tenantRef(),
    agentId: uuid('agent_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    agentVersion: integer('agent_version'),
    callId: uuid('call_id').references(() => calls.id, { onDelete: 'cascade' }),
    isTest: boolean('is_test').notNull().default(false),
    status: text('status').notNull().default('running'), // running | completed | transferred | failed | abandoned
    currentNodeId: text('current_node_id'),
    steps: jsonb('steps').$type<{ nodeId: string; type: string; label?: string; at: string; input?: unknown; output?: unknown; branch?: string | null; error?: string | null; durationMs?: number }[]>().notNull().default([]),
    variables: jsonb('variables').$type<Record<string, unknown>>().notNull().default({}),
    error: text('error'),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
  },
  (t) => [index('flow_executions_agent_idx').on(t.agentId, t.startedAt), index('flow_executions_tenant_idx').on(t.tenantId, t.startedAt), index('flow_executions_call_idx').on(t.callId)],
);

// ---------------------------------------------------------------- Forms

export const forms = pgTable(
  'forms',
  {
    id: id(),
    tenantId: tenantRef(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    fields: jsonb('fields').$type<{ key: string; label: string; type: string; required: boolean; options?: string[]; prompt?: string }[]>().notNull().default([]),
    settings: jsonb('settings').$type<Record<string, any>>().notNull().default({}),
    googleSheet: jsonb('google_sheet').$type<{ spreadsheetId: string; spreadsheetName?: string; sheetName: string } | null>(),
    isActive: boolean('is_active').notNull().default(true),
    submissionCount: integer('submission_count').notNull().default(0),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('forms_tenant_idx').on(t.tenantId)],
);

export const formSubmissions = pgTable(
  'form_submissions',
  {
    id: id(),
    tenantId: tenantRef(),
    formId: uuid('form_id')
      .notNull()
      .references(() => forms.id, { onDelete: 'cascade' }),
    callId: uuid('call_id').references(() => calls.id, { onDelete: 'set null' }),
    contactId: uuid('contact_id').references(() => contacts.id, { onDelete: 'set null' }),
    agentId: uuid('agent_id').references(() => agents.id, { onDelete: 'set null' }),
    nodeId: text('node_id'),
    source: text('source').notNull().default('call'), // call | widget | api | manual
    data: jsonb('data').$type<Record<string, unknown>>().notNull().default({}),
    status: text('status').notNull().default('new'), // new | reviewed | archived
    routedTo: text('routed_to'),
    createdAt: createdAt(),
  },
  (t) => [index('form_submissions_form_idx').on(t.formId, t.createdAt), index('form_submissions_tenant_idx').on(t.tenantId, t.createdAt)],
);

// ---------------------------------------------------------------- Third-party integrations (Google, WhatsApp)

export const integrationConnections = pgTable(
  'integration_connections',
  {
    id: id(),
    tenantId: tenantRef(),
    provider: text('provider').notNull(), // google | whatsapp
    status: text('status').notNull().default('connected'), // connected | error | disconnected
    mode: text('mode').notNull().default('live'), // live | sandbox
    accountLabel: text('account_label').notNull().default(''),
    encryptedTokens: text('encrypted_tokens'),
    tokenExpiresAt: timestamp('token_expires_at', { withTimezone: true }),
    scopes: jsonb('scopes').$type<string[]>().notNull().default([]),
    config: jsonb('config').$type<Record<string, any>>().notNull().default({}),
    lastSyncAt: timestamp('last_sync_at', { withTimezone: true }),
    lastError: text('last_error'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('integration_connections_uq').on(t.tenantId, t.provider)],
);

export const integrationSyncLogs = pgTable(
  'integration_sync_logs',
  {
    id: id(),
    tenantId: tenantRef(),
    provider: text('provider').notNull(),
    operation: text('operation').notNull(), // calendar.create | calendar.update | calendar.delete | calendar.pull | sheets.append | whatsapp.send …
    status: text('status').notNull(), // success | failed | skipped
    targetRef: text('target_ref'),
    message: text('message').notNull().default(''),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [index('integration_sync_logs_tenant_idx').on(t.tenantId, t.createdAt)],
);

// ---------------------------------------------------------------- Messaging (WhatsApp)

export const messageTemplates = pgTable(
  'message_templates',
  {
    id: id(),
    tenantId: tenantRef(),
    channel: text('channel').notNull().default('whatsapp'),
    name: text('name').notNull(),
    language: text('language').notNull().default('en_US'),
    category: text('category').notNull().default('UTILITY'), // UTILITY | MARKETING | AUTHENTICATION
    body: text('body').notNull(),
    headerText: text('header_text'),
    footerText: text('footer_text'),
    buttons: jsonb('buttons').$type<{ type: string; text: string; value?: string }[]>().notNull().default([]),
    status: text('status').notNull().default('draft'), // draft | pending | approved | rejected
    providerTemplateId: text('provider_template_id'),
    rejectionReason: text('rejection_reason'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('message_templates_uq').on(t.tenantId, t.channel, t.name, t.language)],
);

export const messages = pgTable(
  'messages',
  {
    id: id(),
    tenantId: tenantRef(),
    channel: text('channel').notNull().default('whatsapp'),
    direction: text('direction').notNull(), // outbound | inbound
    contactId: uuid('contact_id').references(() => contacts.id, { onDelete: 'set null' }),
    toNumber: text('to_number').notNull(),
    fromNumber: text('from_number'),
    body: text('body').notNull().default(''),
    templateId: uuid('template_id').references(() => messageTemplates.id, { onDelete: 'set null' }),
    templateVars: jsonb('template_vars').$type<string[]>().notNull().default([]),
    status: text('status').notNull().default('queued'), // queued | sent | delivered | read | failed | received
    provider: text('provider').notNull(), // meta | twilio | simulator
    providerMessageId: text('provider_message_id'),
    error: text('error'),
    callId: uuid('call_id'),
    source: text('source').notNull().default('manual'), // manual | workflow | flow | api | inbound
    createdBy: uuid('created_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('messages_tenant_idx').on(t.tenantId, t.createdAt),
    index('messages_contact_idx').on(t.contactId, t.createdAt),
    uniqueIndex('messages_provider_uq').on(t.provider, t.providerMessageId),
  ],
);

// ---------------------------------------------------------------- Website voice widget

export const widgets = pgTable(
  'widgets',
  {
    id: id(),
    tenantId: tenantRef(),
    agentId: uuid('agent_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    publicKey: text('public_key').notNull(),
    allowedDomains: jsonb('allowed_domains').$type<string[]>().notNull().default([]),
    appearance: jsonb('appearance').$type<Record<string, any>>().notNull().default({}),
    settings: jsonb('settings').$type<Record<string, any>>().notNull().default({}),
    isActive: boolean('is_active').notNull().default(true),
    conversationCount: integer('conversation_count').notNull().default(0),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('widgets_public_key_uq').on(t.publicKey), index('widgets_tenant_idx').on(t.tenantId)],
);

// ---------------------------------------------------------------- SIP trunks

export const sipTrunks = pgTable(
  'sip_trunks',
  {
    id: id(),
    tenantId: uuid('tenant_id').references(() => tenants.id, { onDelete: 'cascade' }), // null = platform-wide
    name: text('name').notNull(),
    kind: text('kind').notNull(), // custom | twilio_byoc | openai_sip
    host: text('host').notNull(),
    port: integer('port').notNull().default(5060),
    transport: text('transport').notNull().default('udp'), // udp | tcp | tls
    username: text('username'),
    encryptedPassword: text('encrypted_password'),
    callerId: text('caller_id'),
    settings: jsonb('settings').$type<Record<string, any>>().notNull().default({}),
    status: text('status').notNull().default('active'), // active | disabled | error
    lastTestAt: timestamp('last_test_at', { withTimezone: true }),
    lastTestResult: text('last_test_result'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('sip_trunks_tenant_idx').on(t.tenantId)],
);

// ---------------------------------------------------------------- Business verification (KYC)

export const kycSubmissions = pgTable(
  'kyc_submissions',
  {
    id: id(),
    tenantId: tenantRef(),
    status: text('status').notNull().default('draft'), // draft | submitted | in_review | approved | rejected
    businessName: text('business_name').notNull().default(''),
    businessType: text('business_type').notNull().default(''),
    registrationNumber: text('registration_number').notNull().default(''),
    taxId: text('tax_id').notNull().default(''),
    website: text('website').notNull().default(''),
    address: jsonb('address').$type<{ line1?: string; line2?: string; city?: string; region?: string; postalCode?: string; country?: string }>().notNull().default({}),
    contact: jsonb('contact').$type<{ name?: string; email?: string; phone?: string }>().notNull().default({}),
    documents: jsonb('documents').$type<{ key: string; name: string; type: string; sizeBytes: number; uploadedAt: string }[]>().notNull().default([]),
    regulatoryBundles: jsonb('regulatory_bundles').$type<{ country: string; numberType: string; provider: string; sid: string; status: string; updatedAt: string }[]>().notNull().default([]),
    reviewNotes: text('review_notes'),
    reviewedBy: uuid('reviewed_by').references(() => users.id, { onDelete: 'set null' }),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('kyc_submissions_tenant_uq').on(t.tenantId), index('kyc_submissions_status_idx').on(t.status)],
);

// ---------------------------------------------------------------- Platform: plugins & translations

export const plugins = pgTable('plugins', {
  key: text('key').primaryKey(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  category: text('category').notNull().default('integration'),
  version: text('version').notNull().default('1.0.0'),
  enabled: boolean('enabled').notNull().default(true),
  isCore: boolean('is_core').notNull().default(false),
  config: jsonb('config').$type<Record<string, any>>().notNull().default({}),
  installedAt: createdAt(),
  updatedAt: updatedAt(),
});

export const translations = pgTable(
  'translations',
  {
    id: id(),
    locale: text('locale').notNull(),
    key: text('key').notNull(),
    value: text('value').notNull(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('translations_uq').on(t.locale, t.key)],
);

// ---------------------------------------------------------------- Developer API, object storage, website crawl

/** Stored responses for Idempotency-Key replays on public API writes (per tenant + operation). */
export const apiIdempotencyKeys = pgTable(
  'api_idempotency_keys',
  {
    id: id(),
    tenantId: tenantRef(),
    scope: text('scope').notNull(),
    key: text('key').notNull(),
    requestHash: text('request_hash').notNull(),
    statusCode: integer('status_code').notNull(),
    response: jsonb('response').$type<unknown>(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('api_idempotency_uq').on(t.tenantId, t.scope, t.key), index('api_idempotency_created_idx').on(t.createdAt)],
);

/** Bring-your-own S3-compatible bucket for a workspace (credentials encrypted at rest). */
export const tenantStorageSettings = pgTable('tenant_storage_settings', {
  tenantId: uuid('tenant_id')
    .primaryKey()
    .references(() => tenants.id, { onDelete: 'cascade' }),
  enabled: boolean('enabled').notNull().default(false),
  provider: text('provider').notNull().default('s3'), // s3 | r2 | b2 | minio | spaces | other
  endpoint: text('endpoint').notNull().default(''),
  region: text('region').notNull().default('us-east-1'),
  bucket: text('bucket').notNull().default(''),
  prefix: text('prefix').notNull().default(''),
  forcePathStyle: boolean('force_path_style').notNull().default(false),
  credentialsEnc: text('credentials_enc'),
  accessKeyHint: text('access_key_hint'),
  lastTestedAt: timestamp('last_tested_at', { withTimezone: true }),
  lastTestOk: boolean('last_test_ok'),
  lastTestError: text('last_test_error'),
  updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** One crawled page of a website knowledge source. */
export const knowledgePages = pgTable(
  'knowledge_pages',
  {
    id: id(),
    sourceId: uuid('source_id')
      .notNull()
      .references(() => knowledgeSources.id, { onDelete: 'cascade' }),
    tenantId: tenantRef(),
    url: text('url').notNull(),
    canonicalUrl: text('canonical_url').notNull(),
    title: text('title'),
    depth: integer('depth').notNull().default(0),
    status: text('status').notNull().default('pending'), // pending | indexed | unchanged | skipped | failed | removed
    httpStatus: integer('http_status'),
    contentHash: text('content_hash'),
    chunkCount: integer('chunk_count').notNull().default(0),
    sizeBytes: integer('size_bytes').notNull().default(0),
    error: text('error'),
    lastFetchedAt: timestamp('last_fetched_at', { withTimezone: true }),
    lastChangedAt: timestamp('last_changed_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('knowledge_pages_source_url_uq').on(t.sourceId, t.canonicalUrl), index('knowledge_pages_tenant_idx').on(t.tenantId, t.sourceId)],
);

// ---------------------------------------------------------------- Voice cloning (voice_audio feature)

/**
 * Tenant-owned cloned voices. The ElevenLabs account (platform key) is shared across tenants, so
 * this table is the ownership record: clones are only listed/usable for the tenant that created them.
 */
export const voiceClones = pgTable(
  'voice_clones',
  {
    id: id(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    /** elevenlabs | sandbox */
    provider: text('provider').notNull().default('elevenlabs'),
    providerVoiceId: text('provider_voice_id').notNull(),
    /** Sandbox clones speak with this demo voice. */
    baseVoiceId: text('base_voice_id'),
    /** Which credential created it (tenant | platform | env | pool | sandbox) — informs deletion. */
    credentialSource: text('credential_source').notNull().default('sandbox'),
    status: text('status').notNull().default('ready'),
    requiresVerification: boolean('requires_verification').notNull().default(false),
    samples: jsonb('samples').$type<{ key: string; name: string; type: string; sizeBytes: number }[]>().notNull().default([]),
    consentGivenBy: text('consent_given_by').notNull(),
    consentStatement: text('consent_statement').notNull(),
    consentAttestedBy: uuid('consent_attested_by').references(() => users.id, { onDelete: 'set null' }),
    consentAttestedAt: timestamp('consent_attested_at', { withTimezone: true }).notNull(),
    consentIp: text('consent_ip'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('voice_clones_tenant_idx').on(t.tenantId, t.createdAt), uniqueIndex('voice_clones_provider_voice_uq').on(t.providerVoiceId)],
);
