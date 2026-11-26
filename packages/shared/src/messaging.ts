import { z } from 'zod';

export const WHATSAPP_PROVIDERS = ['meta', 'twilio', 'sandbox'] as const;
export type WhatsAppProviderName = (typeof WHATSAPP_PROVIDERS)[number];
export const WHATSAPP_TEMPLATE_CATEGORIES = ['UTILITY', 'MARKETING', 'AUTHENTICATION'] as const;
export const WHATSAPP_TEMPLATE_STATUSES = ['draft', 'pending', 'approved', 'rejected'] as const;
export type WhatsAppTemplateStatus = (typeof WHATSAPP_TEMPLATE_STATUSES)[number];
export const MESSAGE_STATUSES = ['queued', 'sent', 'delivered', 'read', 'failed', 'received'] as const;
export type MessageStatus = (typeof MESSAGE_STATUSES)[number];
export const MESSAGE_DIRECTIONS = ['outbound', 'inbound'] as const;

/** Meta / Twilio customer-service window: free-form text is allowed only this long after the contact's last inbound message. */
export const WHATSAPP_WINDOW_HOURS = 24;

export const whatsappConnectSchema = z.discriminatedUnion('provider', [
  z.object({
    provider: z.literal('meta'),
    phoneNumberId: z.string().min(5).max(40),
    businessAccountId: z.string().min(5).max(40),
    accessToken: z.string().min(20).max(1000),
    displayNumber: z.string().max(32).default(''),
    /** Optional per-workspace Meta app secret for webhook signatures (falls back to the platform META_APP_SECRET). */
    appSecret: z.string().min(16).max(200).optional(),
  }),
  z.object({ provider: z.literal('twilio'), fromNumber: z.string().regex(/^\+[1-9]\d{6,14}$/) }),
  z.object({ provider: z.literal('sandbox'), displayNumber: z.string().max(32).default('+1 555 0100') }),
]);
export type WhatsAppConnectInput = z.infer<typeof whatsappConnectSchema>;

export const messageTemplateSchema = z.object({
  name: z.string().regex(/^[a-z0-9_]{1,60}$/, 'Lowercase letters, digits and _ only'),
  language: z.string().max(10).default('en_US'),
  category: z.enum(WHATSAPP_TEMPLATE_CATEGORIES).default('UTILITY'),
  body: z.string().trim().min(1).max(1024),
  headerText: z.string().trim().max(60).nullable().optional(),
  footerText: z.string().trim().max(60).nullable().optional(),
  buttons: z.array(z.object({ type: z.enum(['QUICK_REPLY', 'URL', 'PHONE_NUMBER']), text: z.string().max(25), value: z.string().max(2000).optional() })).max(3).default([]),
});

/** Template create/update input: Twilio templates reference a pre-approved Content SID (HX…). */
export const messageTemplateInputSchema = messageTemplateSchema
  .extend({ contentSid: z.string().regex(/^HX[0-9a-fA-F]{32}$/, 'Content SID looks like HX followed by 32 hex characters').optional() })
  .superRefine((v, ctx) => {
    const issue = templateVariableIssue(v.body);
    if (issue) ctx.addIssue({ code: 'custom', path: ['body'], message: issue });
  });

export const sendMessageSchema = z
  .object({
    contactId: z.string().uuid().optional(),
    to: z.string().regex(/^\+[1-9]\d{6,14}$/).optional(),
    templateId: z.string().uuid().optional(),
    templateVars: z.array(z.string().max(500)).max(10).default([]),
    body: z.string().trim().max(4096).optional(),
  })
  .refine((v) => v.contactId || v.to, 'Choose a contact or a phone number')
  .refine((v) => v.templateId || v.body, 'Choose a template or write a message');

// ------------------------------------------------------------------ Template variables

const VAR_RE = /\{\{\s*(\d{1,2})\s*\}\}/g;

/** Number of positional variables ({{1}}…{{n}}) a template body uses. */
export function templateVariableCount(body: string): number {
  let max = 0;
  for (const m of body.matchAll(VAR_RE)) max = Math.max(max, Number(m[1]));
  return max;
}

/** Meta requires variables to be numbered sequentially from {{1}}. Returns a message when they are not. */
export function templateVariableIssue(body: string): string | null {
  const used = new Set<number>();
  for (const m of body.matchAll(VAR_RE)) used.add(Number(m[1]));
  if (!used.size) return null;
  const max = Math.max(...used);
  if (max > 10) return 'Templates support at most 10 variables';
  for (let i = 1; i <= max; i++) if (!used.has(i)) return `Variables must be numbered {{1}} to {{${max}}} without gaps (missing {{${i}}})`;
  return null;
}

/** Replace {{1}}…{{n}} with values; missing values stay visible as the placeholder. */
export function renderTemplateBody(body: string, vars: (string | null | undefined)[]): string {
  return body.replace(VAR_RE, (whole, n: string) => {
    const v = vars[Number(n) - 1];
    return v === undefined || v === null || v === '' ? whole : String(v);
  });
}

// ------------------------------------------------------------------ Workflow action configs

/** `send_whatsapp`: either an approved template (vars may use {{name}}, {{first_name}} or event paths like {{appointment.startsAt}}) or free text. */
export const sendWhatsAppActionSchema = z
  .object({
    templateId: z.string().uuid().optional().or(z.literal('')),
    templateVars: z.array(z.string().max(500)).max(10).default([]),
    body: z.string().max(4096).optional(),
  })
  .refine((v) => !!v.templateId || !!v.body?.trim(), 'Choose a template or write a message');

export const sheetColumnSchema = z.object({ header: z.string().trim().min(1).max(80), path: z.string().trim().min(1).max(120) });
/** `append_google_sheet`: one row per event, each column read from an event field path (e.g. contact.phone). */
export const appendSheetActionSchema = z.object({
  spreadsheetId: z.string().trim().min(10).max(200),
  sheetName: z.string().trim().min(1).max(100).default('Sheet1'),
  columns: z.array(sheetColumnSchema).min(1).max(30),
});

/** Event fields offered in the Google Sheet column picker (any dot-path from the event payload also works). */
export const SHEET_COLUMN_SUGGESTIONS: { path: string; label: string }[] = [
  { path: '$event.type', label: 'Event type' },
  { path: '$event.createdAt', label: 'Event time' },
  { path: 'contact.firstName', label: 'Contact first name' },
  { path: 'contact.lastName', label: 'Contact last name' },
  { path: 'contact.phone', label: 'Contact phone' },
  { path: 'contact.email', label: 'Contact email' },
  { path: 'contact.leadStage', label: 'Lead stage' },
  { path: 'call.id', label: 'Call id' },
  { path: 'call.direction', label: 'Call direction' },
  { path: 'call.disposition', label: 'Call disposition' },
  { path: 'call.durationSec', label: 'Call duration (sec)' },
  { path: 'insights.summary', label: 'Call summary' },
  { path: 'insights.leadScore', label: 'Lead score' },
  { path: 'form.name', label: 'Form name' },
  { path: 'message.body', label: 'WhatsApp message text' },
  { path: 'startsAt', label: 'Appointment start' },
];
