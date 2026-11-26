import { z } from 'zod';

export const FORM_FIELD_TYPES = ['text', 'number', 'email', 'phone', 'date', 'select', 'boolean', 'textarea'] as const;
export type FormFieldType = (typeof FORM_FIELD_TYPES)[number];

export const FORM_FIELD_TYPE_LABELS: Record<FormFieldType, string> = {
  text: 'Short text',
  textarea: 'Long text',
  number: 'Number',
  email: 'Email',
  phone: 'Phone',
  date: 'Date',
  select: 'Choice',
  boolean: 'Yes / No',
};

export const FORM_SUBMISSION_SOURCES = ['call', 'widget', 'api', 'manual', 'flow'] as const;
export type FormSubmissionSource = (typeof FORM_SUBMISSION_SOURCES)[number];
export const FORM_SUBMISSION_STATUSES = ['new', 'reviewed', 'archived'] as const;
export type FormSubmissionStatus = (typeof FORM_SUBMISSION_STATUSES)[number];

export const formFieldSchema = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'Use lowercase letters, digits and _'),
  label: z.string().trim().min(1).max(80),
  type: z.enum(FORM_FIELD_TYPES).default('text'),
  required: z.boolean().default(false),
  options: z.array(z.string().trim().max(80)).max(30).optional(),
  /** How the agent asks for this field on a call. Defaults to the label. */
  prompt: z.string().trim().max(300).optional(),
});
export type FormField = z.infer<typeof formFieldSchema>;

/** What happens after a submission: notify, tag, move the lead, transfer the caller. */
export const formRoutingSchema = z.object({
  successMessage: z.string().trim().max(500).default('Thank you, I have recorded that.'),
  addTags: z.array(z.string().trim().max(40)).max(10).default([]),
  leadStage: z.string().max(30).nullable().default(null),
  transferNumber: z.string().max(32).default(''),
  notifyEmails: z.array(z.string().email()).max(10).default([]),
  createTask: z.boolean().default(false),
});
export type FormRouting = z.infer<typeof formRoutingSchema>;

/** A Google Sheet target: spreadsheet id (or a pasted spreadsheet URL) plus a tab name. */
export const googleSheetTargetSchema = z.object({
  spreadsheetId: z.string().trim().min(1).max(300),
  spreadsheetName: z.string().max(200).optional(),
  sheetName: z.string().trim().min(1).max(100),
});
export type GoogleSheetTarget = z.infer<typeof googleSheetTargetSchema>;

export const formSchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    description: z.string().trim().max(500).default(''),
    fields: z.array(formFieldSchema).min(1, 'Add at least one field').max(30),
    settings: formRoutingSchema.default(formRoutingSchema.parse({})),
    googleSheet: z.object({ spreadsheetId: z.string().max(300), spreadsheetName: z.string().max(200).optional(), sheetName: z.string().max(100) }).nullable().default(null),
    isActive: z.boolean().default(true),
  })
  .superRefine((f, ctx) => {
    const seen = new Set<string>();
    f.fields.forEach((field, i) => {
      if (seen.has(field.key)) ctx.addIssue({ code: 'custom', path: ['fields', i, 'key'], message: `Duplicate field key "${field.key}"` });
      seen.add(field.key);
      if (field.type === 'select' && !(field.options ?? []).filter(Boolean).length) ctx.addIssue({ code: 'custom', path: ['fields', i, 'options'], message: `Add at least one option to "${field.label}"` });
    });
  });
export type FormInput = z.infer<typeof formSchema>;

export const formSubmissionInputSchema = z.object({
  data: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
  contactId: z.string().uuid().optional(),
  callId: z.string().uuid().optional(),
});

export const formSubmissionUpdateSchema = z.object({ status: z.enum(FORM_SUBMISSION_STATUSES) });

/** Extracts a spreadsheet id from a pasted Google Sheets URL, or returns the id itself. */
export function parseSpreadsheetId(input: string): string | null {
  const s = (input ?? '').trim();
  const m = s.match(/\/spreadsheets\/d\/([A-Za-z0-9_-]{10,200})/);
  if (m) return m[1]!;
  return /^[A-Za-z0-9_-]{10,200}$/.test(s) ? s : null;
}

// ---------------------------------------------------------------- Google Workspace

export const GOOGLE_OAUTH_SCOPES = [
  'openid',
  'email',
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/calendar.readonly',
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/drive.metadata.readonly',
] as const;

/** Tenant-editable Google connection settings (stored in integration_connections.config). */
export const googleConfigSchema = z.object({
  calendar: z
    .object({
      enabled: z.boolean().default(true),
      calendarId: z.string().trim().min(1).max(300).default('primary'),
      calendarName: z.string().max(200).optional(),
      /** Apply time changes and cancellations made in Google Calendar back to appointments. */
      twoWay: z.boolean().default(true),
    })
    .default({ enabled: true, calendarId: 'primary', twoWay: true }),
  sheets: z
    .object({
      calls: googleSheetTargetSchema.nullable().default(null),
      appointments: googleSheetTargetSchema.nullable().default(null),
    })
    .default({ calls: null, appointments: null }),
});
export type GoogleConfig = z.infer<typeof googleConfigSchema>;
