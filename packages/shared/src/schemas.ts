import { z } from 'zod';
import {
  AGENT_STATUSES,
  CALL_DIRECTIONS,
  CAMPAIGN_GOALS,
  CAMPAIGN_TYPES,
  CONSENT_STATUSES,
  LEAD_STAGES,
  LEAD_TEMPERATURES,
  RETRYABLE_OUTCOMES,
  TENANT_STATUSES,
} from './constants';
import { API_SCOPES, TENANT_ROLES } from './rbac';
import { WEBHOOK_EVENTS, WORKFLOW_ACTIONS, WORKFLOW_CONDITION_OPS } from './events';
import { AGENT_TYPES, AMBIENT_SOUNDS, DEFAULT_AMBIENT_VOLUME, DEFAULT_REALTIME_MODEL, REALTIME_REASONING_EFFORTS, VOICE_ENGINES } from './constants';
import { flowSchema, flowStateSchema, incomingConfigSchema } from './flow';
import { DEFAULT_BOOKING_RULES, bookingRulesSchema } from './scheduling';

const trimmed = (max = 200) => z.string().trim().max(max);

export const passwordSchema = z
  .string()
  .min(8, 'Use at least 8 characters')
  .max(128)
  .regex(/[A-Z]/, 'Add an uppercase letter')
  .regex(/[a-z]/, 'Add a lowercase letter')
  .regex(/[0-9]/, 'Add a number');

export const emailSchema = z.string().trim().toLowerCase().email('Enter a valid email address').max(254);

// ---------- Auth ----------
export const registerSchema = z.object({
  name: trimmed(120).min(2, 'Enter your name'),
  email: emailSchema,
  password: passwordSchema,
  companyName: trimmed(120).min(2, 'Enter your company name'),
  timezone: z.string().max(64).optional(),
  country: z.string().length(2).optional(),
  acceptTerms: z.literal(true, { message: 'You must accept the terms' }),
});
export type RegisterInput = z.infer<typeof registerSchema>;

export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, 'Enter your password').max(128),
});

export const forgotPasswordSchema = z.object({ email: emailSchema });
export const resetPasswordSchema = z.object({ token: z.string().min(20).max(200), password: passwordSchema });
export const verifyEmailSchema = z.object({ token: z.string().min(20).max(200) });
export const changePasswordSchema = z.object({ currentPassword: z.string().min(1), newPassword: passwordSchema });
export const updateProfileSchema = z.object({ name: trimmed(120).min(2) });
/** Deleting your own account: the current password plus typing DELETE. */
export const deleteAccountSchema = z.object({
  password: z.string().min(1, 'Enter your password').max(128),
  confirm: z.literal('DELETE', { message: 'Type DELETE to confirm' }),
});
/** Days a closed workspace is kept (and can be reopened by the Super Admin) before it is erased. */
export const CLOSED_WORKSPACE_RETENTION_DAYS = 30;

// ---------- Tenant ----------
export const complianceSettingsSchema = z.object({
  allowedCountries: z.array(z.string().length(2)).max(50).default([]),
  callingHoursStart: z.string().regex(/^\d{2}:\d{2}$/).default('09:00'),
  callingHoursEnd: z.string().regex(/^\d{2}:\d{2}$/).default('20:00'),
  requireConsent: z.boolean().default(true),
  aiDisclosureEnabled: z.boolean().default(true),
  aiDisclosureMessage: trimmed(500).default('This call is being made by an AI assistant on behalf of {{company}}.'),
  recordingDisclosureMessage: trimmed(500).default('This call may be recorded for quality and training purposes.'),
  dncListReviewed: z.boolean().default(false),
  acknowledgedTerms: z.boolean().default(false),
  acknowledgedAt: z.string().nullable().optional(),
});
export type ComplianceSettings = z.infer<typeof complianceSettingsSchema>;

export const recordingPolicySchema = z.object({
  enabled: z.boolean().default(true),
  requireConsent: z.boolean().default(true),
  retentionDays: z.number().int().min(1).max(3650).default(90),
  transcriptRetentionDays: z.number().int().min(1).max(3650).default(365),
});
export type RecordingPolicy = z.infer<typeof recordingPolicySchema>;

export const updateTenantSchema = z.object({
  name: trimmed(120).min(2).optional(),
  timezone: z.string().max(64).optional(),
  country: z.string().length(2).optional(),
  locale: z.string().max(16).optional(),
  industry: trimmed(80).optional(),
  website: z.string().url().max(300).or(z.literal('')).optional(),
  lowCreditThreshold: z.number().int().min(0).max(1_000_000).optional(),
  compliance: complianceSettingsSchema.partial().optional(),
  recordingPolicy: recordingPolicySchema.partial().optional(),
});

// A member/invite gets either a built-in `role` or a workspace custom role via `customRoleId` (custom roles feature).
export const inviteMemberSchema = z
  .object({ email: emailSchema, role: z.enum(TENANT_ROLES).refine((r) => r !== 'owner', 'Invite as owner is not allowed').optional(), customRoleId: z.string().uuid().optional() })
  .refine((v) => !!v.role !== !!v.customRoleId, { message: 'Choose exactly one role', path: ['role'] });
export const updateMemberSchema = z
  .object({ role: z.enum(TENANT_ROLES).optional(), customRoleId: z.string().uuid().optional(), status: z.enum(['active', 'deactivated']).optional() })
  .refine((v) => !(v.role && v.customRoleId), { message: 'Choose either a built-in role or a custom role', path: ['role'] });
export const acceptInvitationSchema = z.object({
  token: z.string().min(20).max(200),
  name: trimmed(120).min(2).optional(),
  password: passwordSchema.optional(),
});

// ---------- Agents ----------
export const voiceConfigSchema = z.object({
  provider: z.enum(['elevenlabs', 'simulator']).default('elevenlabs'),
  voiceId: z.string().max(120).default(''),
  voiceName: z.string().max(120).default(''),
  model: z.string().max(80).default('eleven_turbo_v2_5'),
  stability: z.number().min(0).max(1).default(0.5),
  similarityBoost: z.number().min(0).max(1).default(0.75),
  style: z.number().min(0).max(1).default(0.2),
  speed: z.number().min(0.7).max(1.3).default(1),
});

export const agentConfigSchema = z.object({
  objective: trimmed(1000).default(''),
  systemPrompt: z.string().max(20000).default(''),
  greeting: trimmed(1000).default(''),
  closing: trimmed(1000).default(''),
  tone: z.enum(['professional', 'friendly', 'empathetic', 'energetic', 'calm']).default('professional'),
  voice: voiceConfigSchema.default(voiceConfigSchema.parse({})),
  llm: z
    .object({ model: z.string().max(60).default('gpt-4o-mini'), temperature: z.number().min(0).max(1.5).default(0.4) })
    .default({ model: 'gpt-4o-mini', temperature: 0.4 }),
  behavior: z
    .object({
      allowInterruptions: z.boolean().default(true),
      silenceTimeoutSec: z.number().int().min(2).max(60).default(8),
      /** Seconds of caller silence that end a turn (0.5–5.0). */
      turnTimeoutSec: z.number().min(0.5).max(5).default(1.2),
      maxDurationSec: z.number().int().min(30).max(3600).default(300),
      fallbackResponse: trimmed(500).default("Sorry, I didn't catch that. Could you say it again?"),
      refusalMessage: trimmed(500).default("I'm not able to help with that, but I can connect you with a member of our team."),
      escalationEnabled: z.boolean().default(true),
      escalationNumber: z.string().max(20).default(''),
      voicemailMessage: trimmed(500).default(''),
    })
    .default({
      allowInterruptions: true,
      silenceTimeoutSec: 8,
      turnTimeoutSec: 1.2,
      maxDurationSec: 300,
      fallbackResponse: "Sorry, I didn't catch that. Could you say it again?",
      refusalMessage: "I'm not able to help with that, but I can connect you with a member of our team.",
      escalationEnabled: true,
      escalationNumber: '',
      voicemailMessage: '',
    }),
  tools: z.array(z.string().max(60)).max(20).default([]),
  knowledgeSourceIds: z.array(z.string().uuid()).max(50).default([]),
  qualification: z
    .object({
      criteria: z.array(trimmed(200)).max(10).default([]),
      hotThreshold: z.number().int().min(0).max(100).default(75),
      warmThreshold: z.number().int().min(0).max(100).default(45),
    })
    .default({ criteria: [], hotThreshold: 75, warmThreshold: 45 }),
  extractionFields: z
    .array(z.object({ key: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/), label: trimmed(80), description: trimmed(200).default('') }))
    .max(15)
    .default([]),
  /** Audio engine: turn-based pipeline or a realtime speech-to-speech engine. */
  engine: z.enum(VOICE_ENGINES).default('pipeline'),
  realtime: z
    .object({
      model: z.string().max(60).default(DEFAULT_REALTIME_MODEL),
      voice: z.string().max(40).default('marin'),
      elevenlabsAgentId: z.string().max(120).default(''),
      /** Sent as session.reasoning.effort only for reasoning-capable models (gpt-realtime-2). */
      reasoningEffort: z.enum(REALTIME_REASONING_EFFORTS).default('low'),
    })
    .default({ model: DEFAULT_REALTIME_MODEL, voice: 'marin', elevenlabsAgentId: '', reasoningEffort: 'low' }),
  /** Background (ambient) sound mixed under the agent's voice on phone calls. */
  ambience: z
    .object({ sound: z.enum(AMBIENT_SOUNDS).default('off'), volume: z.number().int().min(0).max(100).default(DEFAULT_AMBIENT_VOLUME) })
    .default({ sound: 'off', volume: DEFAULT_AMBIENT_VOLUME }),
  /** Detect the caller's language and switch among these (agent language is always included). */
  autoLanguage: z.boolean().default(false),
  additionalLanguages: z.array(z.string().max(10)).max(30).default([]),
  /** Flow agents only. */
  flow: flowSchema.nullable().default(null),
  /**
   * Flow agents only: borrow another (prompt / incoming) agent's voice profile — voice, language(s),
   * engine settings, ambience, knowledge and booking rules. Null = the flow's own settings.
   */
  voiceAgentId: z.string().uuid().nullable().default(null),
  /** Incoming agents only. */
  incoming: incomingConfigSchema.nullable().default(null),
  /** Forms the agent may fill during a call (prompt and incoming agents fill them from the conversation). */
  formIds: z.array(z.string().uuid()).max(10).default([]),
  /** Telephony route for outbound calls placed by this agent. */
  telephony: z
    .object({ provider: z.enum(['default', 'twilio', 'plivo', 'sip']).default('default'), sipTrunkId: z.string().uuid().nullable().default(null) })
    .default({ provider: 'default', sipTrunkId: null }),
  /** Booking rules for the scheduling tools (availability, buffers, hours, capacity, reschedule/cancel). */
  booking: bookingRulesSchema.default(DEFAULT_BOOKING_RULES),
});
export type AgentConfig = z.infer<typeof agentConfigSchema>;

export const createAgentSchema = z.object({
  name: trimmed(80).min(2, 'Name your agent'),
  description: trimmed(500).default(''),
  language: z.string().max(10).default('en-US'),
  timezone: z.string().max(64).default('UTC'),
  direction: z.enum(CALL_DIRECTIONS).default('outbound'),
  agentType: z.enum(AGENT_TYPES).default('prompt'),
  config: agentConfigSchema.partial().default({}),
});
/** Flow Builder: "Create Flow" (a flow is a flow agent under the hood). */
export const createFlowSchema = z.object({
  name: trimmed(80).min(2, 'Name your flow'),
  description: trimmed(500).default(''),
  /** Id from FLOW_TEMPLATES; omitted = starter flow. */
  templateId: z.string().max(80).optional(),
  direction: z.enum(CALL_DIRECTIONS).optional(),
  language: z.string().max(10).optional(),
  timezone: z.string().max(64).optional(),
  voiceAgentId: z.string().uuid().nullable().optional(),
});
export const flowActiveSchema = z.object({ active: z.boolean(), notes: trimmed(500).default('') });

export const updateAgentSchema = z.object({
  name: trimmed(80).min(2).optional(),
  description: trimmed(500).optional(),
  language: z.string().max(10).optional(),
  timezone: z.string().max(64).optional(),
  direction: z.enum(CALL_DIRECTIONS).optional(),
  agentType: z.enum(AGENT_TYPES).optional(),
  status: z.enum(AGENT_STATUSES).optional(),
  config: agentConfigSchema.partial().optional(),
});
export const publishAgentSchema = z.object({ notes: trimmed(300).default('') });
export const testAgentSchema = z.object({
  messages: z
    .array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().max(2000) }))
    .min(1)
    .max(40),
  useDraft: z.boolean().default(true),
  /** Flow / incoming agents: state returned by the previous test turn (null starts over). */
  flowState: flowStateSchema.nullable().optional(),
});

/** Portable agent export (tenant-specific ids are stripped). */
export const AGENT_EXPORT_FORMAT = 'voxpilot.agent';
export const FLOW_EXPORT_FORMAT = 'voxpilot.flow';
export const agentExportSchema = z.object({
  format: z.literal(AGENT_EXPORT_FORMAT),
  version: z.literal(1),
  exportedAt: z.string().max(40).optional(),
  agent: z.object({
    name: trimmed(80).min(2, 'Name your agent'),
    description: trimmed(500).default(''),
    language: z.string().max(10).default('en-US'),
    timezone: z.string().max(64).default('UTC'),
    direction: z.enum(CALL_DIRECTIONS).default('outbound'),
    agentType: z.enum(AGENT_TYPES).default('prompt'),
    config: agentConfigSchema.partial().default({}),
  }),
});
export type AgentExport = z.infer<typeof agentExportSchema>;
export const flowExportSchema = z.object({ format: z.literal(FLOW_EXPORT_FORMAT), version: z.literal(1), flow: flowSchema });

// ---------- Contacts ----------
export const contactInputSchema = z.object({
  firstName: trimmed(80).default(''),
  lastName: trimmed(80).default(''),
  phone: z.string().trim().min(5, 'Phone is required').max(32),
  email: z.string().trim().toLowerCase().email().max(254).or(z.literal('')).optional(),
  company: trimmed(120).optional(),
  tags: z.array(trimmed(40)).max(20).optional(),
  timezone: z.string().max(64).optional(),
  country: z.string().length(2).optional(),
  customFields: z.record(z.string().max(40), z.string().max(500)).optional(),
  consentStatus: z.enum(CONSENT_STATUSES).optional(),
  consentSource: trimmed(120).optional(),
  consentPurpose: trimmed(200).optional(),
  consentEvidence: trimmed(300).optional(),
  leadStage: z.enum(LEAD_STAGES).optional(),
  notes: z.string().max(5000).optional(),
});
export const updateContactSchema = contactInputSchema.partial().extend({
  leadTemperature: z.enum(LEAD_TEMPERATURES).nullable().optional(),
  leadScore: z.number().int().min(0).max(100).optional(),
  archived: z.boolean().optional(),
});

export const contactImportSchema = z.object({
  fileName: trimmed(200),
  csv: z.string().min(1).max(15 * 1024 * 1024),
  mapping: z.record(z.string(), z.string()),
  defaultCountry: z.string().length(2).default('US'),
  defaultConsent: z.enum(CONSENT_STATUSES).default('unknown'),
  consentSource: trimmed(120).default(''),
  duplicateStrategy: z.enum(['skip', 'update']).default('skip'),
  tags: z.array(trimmed(40)).max(10).default([]),
  dryRun: z.boolean().default(false),
});

export const suppressionInputSchema = z.object({ phone: z.string().trim().min(5).max(32), reason: trimmed(200).default('Requested do-not-call') });

// ---------- Campaigns ----------
export const campaignScheduleSchema = z.object({
  startAt: z.string().datetime({ offset: true }).nullable().default(null),
  endAt: z.string().datetime({ offset: true }).nullable().default(null),
  weekdays: z.array(z.number().int().min(0).max(6)).min(1).default([1, 2, 3, 4, 5]),
  windowStart: z.string().regex(/^\d{2}:\d{2}$/).default('09:00'),
  windowEnd: z.string().regex(/^\d{2}:\d{2}$/).default('18:00'),
});
export const retryPolicySchema = z.object({
  maxAttempts: z.number().int().min(1).max(10).default(3),
  retryDelayMinutes: z.number().int().min(1).max(10080).default(60),
  backoffMultiplier: z.number().min(1).max(5).default(2),
  retryOn: z.array(z.enum(RETRYABLE_OUTCOMES)).default(['no_answer', 'busy', 'failed']),
});

export const createCampaignSchema = z.object({
  name: trimmed(120).min(2, 'Name your campaign'),
  description: trimmed(1000).default(''),
  type: z.enum(CAMPAIGN_TYPES).default('outbound'),
  goal: z.enum(CAMPAIGN_GOALS).default('lead_qualification'),
  agentId: z.string().uuid('Select an agent'),
  phoneNumberId: z.string().uuid().nullable().optional(),
  timezone: z.string().max(64).default('UTC'),
  schedule: campaignScheduleSchema.default(campaignScheduleSchema.parse({})),
  maxConcurrent: z.number().int().min(1).max(100).default(3),
  retry: retryPolicySchema.default(retryPolicySchema.parse({})),
  maxCallDurationSec: z.number().int().min(30).max(3600).default(300),
  recordingEnabled: z.boolean().default(true),
  contactIds: z.array(z.string().uuid()).max(50000).default([]),
  contactFilter: z
    .object({ tags: z.array(z.string()).default([]), leadStages: z.array(z.enum(LEAD_STAGES)).default([]), all: z.boolean().default(false) })
    .optional(),
});
export const updateCampaignSchema = createCampaignSchema.partial().omit({ contactIds: true, contactFilter: true });
export const addCampaignContactsSchema = z.object({
  contactIds: z.array(z.string().uuid()).max(50000).default([]),
  contactFilter: z
    .object({ tags: z.array(z.string()).default([]), leadStages: z.array(z.enum(LEAD_STAGES)).default([]), all: z.boolean().default(false) })
    .optional(),
});
export const testCallSchema = z.object({ phone: z.string().trim().min(5).max(32), agentId: z.string().uuid(), contactName: trimmed(80).optional() });

// ---------- Knowledge ----------
export const createKnowledgeTextSchema = z.object({ type: z.literal('text'), name: trimmed(160).min(2), content: z.string().min(20, 'Add at least 20 characters').max(200_000) });
export const createKnowledgeUrlSchema = z.object({ type: z.literal('url'), name: trimmed(160).optional(), url: z.string().url().max(2000), authorized: z.literal(true, { message: 'Confirm you are authorized to use this URL' }) });

// ---------- Integrations ----------
export const webhookEndpointSchema = z.object({
  url: z.string().url().max(2000).refine((u) => /^https?:\/\//.test(u), 'Use http(s)'),
  description: trimmed(200).default(''),
  enabledEvents: z.array(z.enum(WEBHOOK_EVENTS)).min(1, 'Select at least one event'),
  isActive: z.boolean().default(true),
});
export const createApiKeySchema = z.object({
  name: trimmed(80).min(2),
  scopes: z.array(z.enum(API_SCOPES)).min(1, 'Select at least one scope'),
  expiresInDays: z.number().int().min(1).max(730).nullable().default(365),
});

export const workflowConditionSchema = z.object({ field: z.string().max(80), op: z.enum(WORKFLOW_CONDITION_OPS), value: z.union([z.string(), z.number(), z.boolean()]).optional() });
export const workflowActionSchema = z.object({ type: z.enum(WORKFLOW_ACTIONS), config: z.record(z.string(), z.any()).default({}) });
export const workflowSchema = z.object({
  name: trimmed(120).min(2),
  description: trimmed(500).default(''),
  trigger: z.enum(WEBHOOK_EVENTS),
  isActive: z.boolean().default(true),
  match: z.enum(['all', 'any']).default('all'),
  conditions: z.array(workflowConditionSchema).max(10).default([]),
  actions: z.array(workflowActionSchema).min(1, 'Add at least one action').max(10),
});

// ---------- Leads / CRM ----------
export const createTaskSchema = z.object({
  contactId: z.string().uuid(),
  title: trimmed(200).min(2),
  type: z.enum(['callback', 'follow_up', 'review']).default('follow_up'),
  dueAt: z.string().datetime({ offset: true }).nullable().optional(),
});
export const updateTaskSchema = z.object({ status: z.enum(['open', 'done']).optional(), title: trimmed(200).optional(), dueAt: z.string().datetime({ offset: true }).nullable().optional() });
export const createAppointmentSchema = z.object({
  contactId: z.string().uuid(),
  title: trimmed(200).min(2),
  startsAt: z.string().datetime({ offset: true }),
  durationMin: z.number().int().min(5).max(480).default(30),
  notes: z.string().max(2000).default(''),
  /** Apply this agent's booking rules (hours, buffer, capacity); otherwise only overlaps are checked. */
  agentId: z.string().uuid().nullable().optional(),
  /** Book even if the slot is taken / outside hours (requires leads.manage; recorded in the history). */
  force: z.boolean().optional(),
});
export const updateAppointmentSchema = z.object({
  status: z.enum(['scheduled', 'completed', 'cancelled', 'no_show']).optional(),
  startsAt: z.string().datetime({ offset: true }).optional(),
  notes: z.string().max(2000).optional(),
  durationMin: z.number().int().min(5).max(480).optional(),
  /** Stored when status becomes "cancelled". */
  cancelReason: z.string().max(500).optional(),
  force: z.boolean().optional(),
});
/** Query for GET /appointments/availability. */
export const availabilityQuerySchema = z.object({
  agentId: z.string().uuid().optional(),
  from: z.string().datetime({ offset: true }).optional(),
  days: z.coerce.number().int().min(1).max(31).default(7),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  durationMin: z.coerce.number().int().min(5).max(480).optional(),
});

// ---------- Billing ----------
export const checkoutSchema = z.object({ planId: z.string().uuid(), interval: z.enum(['month', 'year']).default('month'), provider: z.string().max(30).default('sandbox') });
export const purchaseCreditsSchema = z.object({ packageId: z.string().uuid(), provider: z.string().max(30).default('sandbox') });

// ---------- Phone numbers ----------
export const searchNumbersSchema = z.object({ country: z.string().length(2).default('US'), areaCode: z.string().max(6).optional(), contains: z.string().max(10).optional() });
export const purchaseNumberSchema = z.object({ numberE164: z.string().regex(/^\+[1-9]\d{6,14}$/), country: z.string().length(2), friendlyName: trimmed(80).optional() });
export const updateNumberSchema = z.object({
  friendlyName: trimmed(80).optional(),
  inboundAgentId: z.string().uuid().nullable().optional(),
  businessHours: z
    .object({ enabled: z.boolean(), start: z.string().regex(/^\d{2}:\d{2}$/), end: z.string().regex(/^\d{2}:\d{2}$/), weekdays: z.array(z.number().int().min(0).max(6)), timezone: z.string().max(64) })
    .optional(),
  afterHoursMessage: trimmed(500).optional(),
});

// ---------- Super admin ----------
export const planSchema = z.object({
  name: trimmed(60).min(2),
  slug: z.string().regex(/^[a-z0-9-]{2,40}$/),
  description: trimmed(300).default(''),
  priceMonthly: z.number().int().min(0),
  priceYearly: z.number().int().min(0),
  currency: z.string().length(3).default('USD'),
  includedCredits: z.number().int().min(0),
  trialDays: z.number().int().min(0).max(90).default(0),
  limits: z.object({
    agents: z.number().int().min(-1),
    campaigns: z.number().int().min(-1),
    contacts: z.number().int().min(-1),
    concurrentCalls: z.number().int().min(1),
    phoneNumbers: z.number().int().min(-1),
    teamMembers: z.number().int().min(-1),
    knowledgeMb: z.number().int().min(1),
    /** Max cloned voices (−1 = unlimited; omitted = platform default). */
    voiceClones: z.number().int().min(-1).optional(),
  }),
  features: z.array(trimmed(120)).max(20).default([]),
  isActive: z.boolean().default(true),
  isPublic: z.boolean().default(true),
  isFeatured: z.boolean().default(false),
  sortOrder: z.number().int().default(0),
});
export const creditPackageSchema = z.object({
  name: trimmed(60).min(2),
  credits: z.number().int().min(1),
  bonusCredits: z.number().int().min(0).default(0),
  price: z.number().int().min(0),
  currency: z.string().length(3).default('USD'),
  isActive: z.boolean().default(true),
});
export const adminTenantUpdateSchema = z.object({ status: z.enum(TENANT_STATUSES).optional(), planId: z.string().uuid().optional(), reason: trimmed(300).min(3, 'A reason is required') });
export const adminCreditAdjustSchema = z.object({ amount: z.number().int().refine((n) => n !== 0, 'Amount cannot be zero'), reason: trimmed(300).min(3), expiresInDays: z.number().int().min(1).max(3650).nullable().default(null) });
/**
 * Platform provider accounts. Secret keys per provider (encrypted at rest):
 *  twilio {accountSid, authToken} · plivo {authId, authToken} · elevenlabs {apiKey}
 *  openai {apiKey, sipWebhookSecret?} + publicConfig {projectId?}
 *  google {clientId, clientSecret} · whatsapp_meta {appSecret, verifyToken}
 *  stripe {secretKey, webhookSecret} · paypal {clientId, clientSecret, webhookId}
 *  razorpay {keyId, keySecret, webhookSecret}
 */
export const PROVIDER_SECRET_KEYS: Record<string, { required: string[]; optional: string[]; publicKeys?: string[] }> = {
  twilio: { required: ['accountSid', 'authToken'], optional: ['defaultFrom'] },
  plivo: { required: ['authId', 'authToken'], optional: [] },
  elevenlabs: { required: ['apiKey'], optional: [] },
  openai: { required: ['apiKey'], optional: ['sipWebhookSecret'], publicKeys: ['projectId'] },
  google: { required: ['clientId', 'clientSecret'], optional: [] },
  whatsapp_meta: { required: ['appSecret', 'verifyToken'], optional: [] },
  stripe: { required: ['secretKey'], optional: ['webhookSecret'] },
  paypal: { required: ['clientId', 'clientSecret'], optional: ['webhookId'] },
  razorpay: { required: ['keyId', 'keySecret'], optional: ['webhookSecret'] },
};
export const providerAccountSchema = z
  .object({
    provider: z.enum(['twilio', 'plivo', 'elevenlabs', 'openai', 'google', 'whatsapp_meta', 'stripe', 'paypal', 'razorpay']),
    label: trimmed(80).min(1),
    mode: z.enum(['live', 'test']).default('test'),
    secrets: z.record(z.string().max(60), z.string().max(500)),
    publicConfig: z.record(z.string().max(60), z.string().max(500)).default({}),
    maxConcurrency: z.number().int().min(1).max(1000).default(10),
    isPool: z.boolean().default(false),
  })
  .superRefine((v, ctx) => {
    const spec = PROVIDER_SECRET_KEYS[v.provider];
    if (!spec) return;
    for (const k of spec.required) if (!v.secrets[k]?.trim()) ctx.addIssue({ code: 'custom', path: ['secrets', k], message: `${k} is required for ${v.provider}` });
    const allowed = new Set([...spec.required, ...spec.optional]);
    for (const k of Object.keys(v.secrets)) if (!allowed.has(k)) ctx.addIssue({ code: 'custom', path: ['secrets', k], message: `Unknown secret field "${k}" for ${v.provider}` });
    const pub = new Set(spec.publicKeys ?? []);
    for (const k of Object.keys(v.publicConfig)) if (!pub.has(k)) ctx.addIssue({ code: 'custom', path: ['publicConfig', k], message: `Unknown public field "${k}" for ${v.provider}` });
  });
export const announcementSchema = z.object({
  title: trimmed(160).min(2),
  body: z.string().max(4000).min(2),
  level: z.enum(['info', 'success', 'warning']).default('info'),
  audience: z.enum(['all', 'owners']).default('all'),
  startsAt: z.string().datetime({ offset: true }).nullable().default(null),
  endsAt: z.string().datetime({ offset: true }).nullable().default(null),
});
export const supportSessionSchema = z.object({ tenantId: z.string().uuid(), reason: trimmed(300).min(10, 'Give a specific reason (10+ chars)'), minutes: z.number().int().min(5).max(120).default(30) });
export const adminNumberSchema = z.object({ numberE164: z.string().regex(/^\+[1-9]\d{6,14}$/), country: z.string().length(2), provider: z.enum(['twilio', 'plivo', 'simulator']).default('twilio'), monthlyCostMinor: z.number().int().min(0).default(115), friendlyName: trimmed(80).optional() });
export const adminAssignNumberSchema = z.object({ tenantId: z.string().uuid().nullable(), reason: trimmed(300).min(3) });

export const paginationSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(25),
  q: z.string().max(200).optional(),
});
