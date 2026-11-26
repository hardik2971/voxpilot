import { z } from 'zod';

export * from './i18n-base';

/** A same-origin path ("/…") or an absolute https:// URL. Blocks javascript:, data: and protocol-relative URLs. */
const safeUrl = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .refine((v) => v === '' || (v.startsWith('/') && !v.startsWith('//')) || /^https:\/\/[^\s"'<>]+$/i.test(v), 'Use a path starting with "/" or an https:// URL');

export const seoSettingsSchema = z.object({
  siteTitle: z.string().trim().max(120).default('VoxPilot — AI Voice Agents, Lead Generation & CRM'),
  metaDescription: z.string().trim().max(300).default('Build AI voice agents that call, qualify and book leads — with a built-in CRM, analytics and compliance controls.'),
  keywords: z.string().trim().max(500).default('AI voice agent, AI calling, lead generation, CRM, voice AI'),
  ogImageUrl: safeUrl(500).default('/social-card.png'),
  canonicalUrl: z
    .string()
    .trim()
    .max(300)
    .refine((v) => v === '' || /^https?:\/\/[a-z0-9.-]+(:\d+)?(\/[^\s"'<>]*)?$/i.test(v), 'Canonical URL must be an absolute http(s) URL')
    .default(''),
  allowIndexing: z.boolean().default(true),
  robotsExtra: z.string().max(2000).default(''),
  sitemapExtraPaths: z
    .array(
      z
        .string()
        .trim()
        .max(200)
        .regex(/^\/[A-Za-z0-9\-._~/%]*$/, 'Sitemap paths must start with "/" and contain only URL-safe characters')
        .refine((v) => !v.includes('..'), 'Invalid path'),
    )
    .max(50)
    .default([]),
});
export type SeoSettings = z.infer<typeof seoSettingsSchema>;

export const brandingSettingsSchema = z.object({
  appName: z.string().trim().min(1).max(60).default('VoxPilot'),
  tagline: z.string().trim().max(120).default('AI Voice & Lead Intelligence'),
  primaryColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#6D28D9'),
  accentColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#A855F7'),
  logoUrl: safeUrl(500).default(''),
  faviconUrl: safeUrl(500).default(''),
  supportEmail: z.string().max(200).default(''),
});
export type BrandingSettings = z.infer<typeof brandingSettingsSchema>;

export const moderationSettingsSchema = z.object({
  bannedWords: z.array(z.string().trim().toLowerCase().min(2).max(60)).max(1000).default([]),
  /** block = reject saves that contain banned words; mask = replace with *** at runtime. */
  mode: z.enum(['block', 'mask']).default('block'),
});
export type ModerationSettings = z.infer<typeof moderationSettingsSchema>;

export const LOCALE_CODE_RE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/;
export const languageEntrySchema = z.object({ code: z.string().min(2).max(10).regex(LOCALE_CODE_RE, 'Use a language code such as "es" or "pt-BR"'), label: z.string().trim().min(1).max(60), enabled: z.boolean().default(true), rtl: z.boolean().default(false) });
export const i18nSettingsSchema = z.object({
  defaultLocale: z.string().max(10).default('en'),
  languages: z.array(languageEntrySchema).max(60).default([{ code: 'en', label: 'English', enabled: true, rtl: false }]),
});
export type LanguageEntry = z.infer<typeof languageEntrySchema>;
export type I18nSettings = z.infer<typeof i18nSettingsSchema>;

/** Translation key/value writes (null or '' removes the override). */
export const translationKeyRe = /^[A-Za-z0-9_.-]{1,120}$/;
export const translationsUpsertSchema = z.object({
  entries: z.record(z.string().regex(translationKeyRe), z.string().max(2000).nullable()).refine((r) => Object.keys(r).length <= 2000, 'Too many entries (max 2000)'),
});
export const translationsImportSchema = z.object({
  messages: z.record(z.string().regex(translationKeyRe), z.string().max(2000)).refine((r) => Object.keys(r).length <= 2000, 'Too many entries (max 2000)'),
  /** true = remove overrides that are not in the file. */
  replace: z.boolean().default(false),
});

/** Built-in feature plugins that the Super Admin can enable or disable platform-wide. */
export const PLUGIN_KEYS = ['flow_builder', 'realtime_voice', 'sip_trunking', 'website_widget', 'forms', 'google_workspace', 'whatsapp', 'kyc', 'rest_api', 'pdf_reports', 'voice_cloning'] as const;
export type PluginKey = (typeof PLUGIN_KEYS)[number];

export interface PluginCatalogEntry {
  name: string;
  description: string;
  category: 'agents' | 'voice' | 'telephony' | 'channels' | 'integrations' | 'compliance' | 'developer' | 'reporting';
  version: string;
  /** Tenant-facing features that stop working while the plugin is disabled. */
  features: string[];
  /** Tenant app routes hidden from the sidebar while disabled. */
  navPaths: string[];
}

/** Registry of built-in feature modules (no third-party code is ever uploaded or executed). */
export const PLUGIN_CATALOG: Record<PluginKey, PluginCatalogEntry> = {
  flow_builder: { name: 'Flow Builder', description: 'Visual node-based conversation flows for AI agents with branching, tools and form steps.', category: 'agents', version: '1.2.0', features: ['Flow Builder page', 'Flow agents', 'Flow execution logs'], navPaths: ['/app/flows'] },
  realtime_voice: { name: 'Realtime Voice Engines', description: 'Speech-to-speech engines (OpenAI Realtime, ElevenLabs Conversational AI) for low-latency calls.', category: 'voice', version: '1.1.0', features: ['Realtime engine selection on agents', 'Browser test calls with realtime engines'], navPaths: [] },
  sip_trunking: { name: 'SIP Trunking', description: 'Bring-your-own-carrier SIP trunks for inbound and outbound calling.', category: 'telephony', version: '1.0.0', features: ['Tenant SIP trunks', 'SIP inbound routing'], navPaths: [] },
  website_widget: { name: 'Website Voice Widget', description: 'Embeddable website widget that lets visitors talk to an AI agent in the browser.', category: 'channels', version: '1.1.0', features: ['Website Widget page', 'Widget embed script & sessions'], navPaths: ['/app/widgets'] },
  forms: { name: 'Forms', description: 'Forms that agents fill during calls, with routing, a submissions inbox, CSV export and Google Sheets sync.', category: 'channels', version: '1.0.0', features: ['Forms page', 'Form submissions & routing', 'Form steps in flows'], navPaths: ['/app/forms'] },
  google_workspace: { name: 'Google Workspace', description: 'Two-way Google Calendar sync for appointments and real-time Google Sheets sync of calls, appointments and forms (OAuth 2.0).', category: 'integrations', version: '1.0.0', features: ['Google Calendar two-way sync', 'Google Sheets sync'], navPaths: [] },
  whatsapp: { name: 'WhatsApp Messaging', description: 'WhatsApp Cloud API inbox, templates and post-call follow-ups.', category: 'channels', version: '1.0.0', features: ['WhatsApp inbox', 'Message templates', 'Post-call WhatsApp follow-ups'], navPaths: ['/app/messaging'] },
  kyc: { name: 'Business Verification (KYC)', description: 'Business verification submissions with document upload and Super Admin review.', category: 'compliance', version: '1.0.0', features: ['Business Verification page', 'Verified badge', 'KYC review queue'], navPaths: ['/app/verification'] },
  rest_api: { name: 'Public REST API', description: 'API keys, scoped REST API access and the interactive API docs.', category: 'developer', version: '1.0.0', features: ['API keys', 'REST API v1', 'API playground'], navPaths: [] },
  pdf_reports: { name: 'PDF Reports', description: 'Downloadable PDF reports for calls, campaigns and analytics.', category: 'reporting', version: '1.0.0', features: ['Call & campaign PDF exports', 'Analytics report downloads'], navPaths: [] },
  voice_cloning: { name: 'Voice Cloning', description: 'ElevenLabs Instant Voice Cloning with consent attestation; cloned voices stay private to the workspace that created them.', category: 'voice', version: '1.0.0', features: ['Clone a voice (Voices page)', 'Cloned voices in voice pickers'], navPaths: [] },
};

/** Per-plugin JSON configuration (free-form object, size-limited). */
export const pluginUpdateSchema = z.object({
  enabled: z.boolean().optional(),
  config: z
    .record(z.string().max(80), z.unknown())
    .refine((v) => JSON.stringify(v).length <= 16_000, 'Plugin config must be under 16 KB')
    .optional(),
});

// ---------------------------------------------------------------- Broadcast targeting

export const ANNOUNCEMENT_TENANT_STATUSES = ['active', 'trial', 'past_due', 'suspended'] as const;
export const announcementTargetingSchema = z.object({
  planIds: z.array(z.string().uuid()).max(50).default([]),
  tenantStatuses: z.array(z.enum(ANNOUNCEMENT_TENANT_STATUSES)).max(4).default([]),
  /** Also email the recipients (owners for owner-only announcements, otherwise every active member). */
  sendEmail: z.boolean().default(false),
});

/**
 * Announcements store their audience in a single text column. Targeted announcements encode the
 * segment as `all|plans=<id,id>|status=<s,s>` so untargeted values stay exactly 'all' / 'owners'.
 */
export function encodeAudience(base: 'all' | 'owners', planIds: string[], statuses: string[]): string {
  const parts: string[] = [base];
  if (planIds.length) parts.push(`plans=${planIds.join(',')}`);
  if (statuses.length) parts.push(`status=${statuses.join(',')}`);
  return parts.join('|');
}
export function decodeAudience(value: string): { base: 'all' | 'owners'; planIds: string[]; statuses: string[] } {
  const [base, ...rest] = (value || 'all').split('|');
  const out = { base: (base === 'owners' ? 'owners' : 'all') as 'all' | 'owners', planIds: [] as string[], statuses: [] as string[] };
  for (const p of rest) {
    const [k, v] = p.split('=');
    const list = (v ?? '').split(',').filter(Boolean);
    if (k === 'plans') out.planIds = list;
    if (k === 'status') out.statuses = list;
  }
  return out;
}
