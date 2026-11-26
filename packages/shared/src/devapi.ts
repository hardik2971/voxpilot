import { z } from 'zod';
import { AGENT_TYPES, CALL_DIRECTIONS, CONSENT_STATUSES, LEAD_STAGES } from './constants';
import { AGENT_EXPORT_FORMAT, agentConfigSchema } from './schemas';

const trimmed = (max = 200) => z.string().trim().max(max);

// ---------------------------------------------------------------- Agent export / import (v2)

/** Current agent export document version. v1 documents (no references block) still import. */
export const AGENT_EXPORT_VERSION = 2;

/** Workspace-specific links exported by name so they can be re-linked in the target workspace. */
export const agentExportReferencesSchema = z.object({
  knowledgeSources: z.array(z.object({ name: trimmed(160), type: z.string().max(20).optional() })).max(50).default([]),
  /** `at`: "config" (agent-level form), "node:<nodeId>" (flow node) or "route:<routeId>" (incoming route). */
  forms: z.array(z.object({ name: trimmed(160), at: z.string().max(80) })).max(200).default([]),
  sipTrunk: z.object({ name: trimmed(160) }).nullable().default(null),
});
export type AgentExportReferences = z.infer<typeof agentExportReferencesSchema>;

export const agentExportDocSchema = z.object({
  format: z.literal(AGENT_EXPORT_FORMAT),
  version: z.union([z.literal(1), z.literal(2)]),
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
  references: agentExportReferencesSchema.optional(),
});
export type AgentExportDoc = z.infer<typeof agentExportDocSchema>;

export const AGENT_IMPORT_MODES = ['create', 'update'] as const;
/** Import options may be sent as top-level body fields or query parameters. */
export const agentImportOptionsSchema = z.object({
  mode: z.enum(AGENT_IMPORT_MODES).default('create'),
  /** Required for mode=update: the agent in this workspace to overwrite (its draft; publish separately). */
  targetAgentId: z.string().uuid().optional(),
  /** Validate and report what would change without writing anything. */
  dryRun: z.boolean().default(false),
});

// ---------------------------------------------------------------- Bulk contacts

export const CONTACT_BATCH_MAX = 1000;
export const CONTACT_IMPORT_JOB_MAX_ROWS = 50_000;
export const CONTACT_MATCH_KEYS = ['externalId', 'phone', 'email'] as const;

/** One contact in a bulk upsert. `phone` is required to create; matching updates may omit it. */
export const bulkContactRowSchema = z.object({
  externalId: trimmed(128).min(1).optional(),
  firstName: trimmed(80).optional(),
  lastName: trimmed(80).optional(),
  phone: z.string().trim().min(5).max(32).optional(),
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
  /** true adds the number to the workspace do-not-call list (and revokes consent). */
  doNotCall: z.boolean().optional(),
});
export type BulkContactRow = z.infer<typeof bulkContactRowSchema>;

export const bulkContactOptionsSchema = z.object({
  /** Match order for upserts (first key present on the row that matches wins). */
  matchBy: z.array(z.enum(CONTACT_MATCH_KEYS)).min(1).max(3).default(['externalId', 'phone', 'email']),
  /** What to do when a row matches an existing contact. */
  onExisting: z.enum(['update', 'skip']).default('update'),
  defaultCountry: z.string().length(2).optional(),
  /** Tags added to every row. */
  tags: z.array(trimmed(40)).max(10).default([]),
  dryRun: z.boolean().default(false),
});
export type BulkContactOptions = z.infer<typeof bulkContactOptionsSchema>;

export const bulkContactBatchSchema = bulkContactOptionsSchema.extend({
  /** Rows are validated one by one (a bad row never fails the batch). */
  contacts: z.array(z.unknown()).min(1, 'Send at least one contact').max(CONTACT_BATCH_MAX, `Send at most ${CONTACT_BATCH_MAX} contacts per request; use an import job for more`),
});

export const contactImportJobSchema = bulkContactOptionsSchema.omit({ dryRun: true }).extend({
  format: z.enum(['json', 'csv']),
  fileName: trimmed(200).default('api-import'),
  contacts: z.array(z.unknown()).max(CONTACT_IMPORT_JOB_MAX_ROWS).optional(),
  csv: z.string().max(15 * 1024 * 1024).optional(),
  /** CSV only: field → column header. Omitted = auto-detect common header names. */
  mapping: z.record(z.string(), z.string()).optional(),
});

// ---------------------------------------------------------------- Object storage (bring your own bucket)

export const STORAGE_PROVIDERS = ['s3', 'r2', 'b2', 'minio', 'spaces', 'other'] as const;
export type StorageProvider = (typeof STORAGE_PROVIDERS)[number];
export const STORAGE_PROVIDER_LABELS: Record<StorageProvider, { label: string; endpointHint: string; pathStyle: boolean }> = {
  s3: { label: 'Amazon S3', endpointHint: 'Leave empty for AWS (uses the region)', pathStyle: false },
  r2: { label: 'Cloudflare R2', endpointHint: 'https://<account-id>.r2.cloudflarestorage.com', pathStyle: true },
  b2: { label: 'Backblaze B2', endpointHint: 'https://s3.<region>.backblazeb2.com', pathStyle: false },
  minio: { label: 'MinIO', endpointHint: 'https://minio.example.com', pathStyle: true },
  spaces: { label: 'DigitalOcean Spaces', endpointHint: 'https://<region>.digitaloceanspaces.com', pathStyle: false },
  other: { label: 'Other S3-compatible', endpointHint: 'https://s3.example.com', pathStyle: true },
};

export const tenantStorageInputSchema = z.object({
  enabled: z.boolean().default(false),
  provider: z.enum(STORAGE_PROVIDERS).default('s3'),
  endpoint: z.string().trim().max(300).refine((u) => !u || /^https:\/\//i.test(u) || /^http:\/\//i.test(u), 'Use an http(s) URL').default(''),
  region: z.string().trim().max(40).default('us-east-1'),
  bucket: z
    .string()
    .trim()
    .min(3, 'Enter the bucket name')
    .max(63)
    .regex(/^[a-z0-9][a-z0-9.\-_]*[a-z0-9]$/i, 'Bucket names use letters, numbers, dots, dashes and underscores'),
  prefix: z
    .string()
    .trim()
    .max(100)
    .regex(/^[a-zA-Z0-9/_\-.]*$/, 'Prefix may only contain letters, numbers, / _ - .')
    .refine((p) => !p.includes('..'), 'Prefix may not contain ..')
    .default(''),
  forcePathStyle: z.boolean().default(false),
  /** Omit both to keep the stored credentials. */
  accessKeyId: z.string().trim().max(200).optional(),
  secretAccessKey: z.string().trim().max(200).optional(),
});
export type TenantStorageInput = z.infer<typeof tenantStorageInputSchema>;

// ---------------------------------------------------------------- Website crawl knowledge source

export const CRAWL_DEFAULT_MAX_PAGES = 50;
export const CRAWL_HARD_MAX_PAGES = 500;
export const CRAWL_MAX_DEPTH = 10;
export const CRAWL_REFRESH_OPTIONS = [0, 24, 168, 720] as const; // hours: never, daily, weekly, monthly

export const websiteCrawlOptionsSchema = z.object({
  startUrl: z.string().trim().url('Enter a valid URL').max(2000),
  useSitemap: z.boolean().default(true),
  includeSubdomains: z.boolean().default(false),
  /** Glob-like path patterns (`/docs/*`, `*.html`). Empty include = everything on the site. */
  includePatterns: z.array(z.string().trim().min(1).max(200)).max(20).default([]),
  excludePatterns: z.array(z.string().trim().min(1).max(200)).max(20).default([]),
  maxPages: z.number().int().min(1).max(CRAWL_HARD_MAX_PAGES).default(CRAWL_DEFAULT_MAX_PAGES),
  maxDepth: z.number().int().min(0).max(CRAWL_MAX_DEPTH).default(3),
  respectRobots: z.literal(true).default(true),
  /** Re-crawl automatically every N hours (0 = manual only). Only changed pages are re-embedded. */
  refreshIntervalHours: z.number().int().min(0).max(720).default(0),
});
export type WebsiteCrawlOptions = z.infer<typeof websiteCrawlOptionsSchema>;

export const createKnowledgeWebsiteSchema = websiteCrawlOptionsSchema.extend({
  type: z.literal('website'),
  name: trimmed(160).optional(),
  authorized: z.literal(true, { message: 'Confirm you are authorized to use this website' }),
});

export const KNOWLEDGE_PAGE_STATUSES = ['pending', 'indexed', 'unchanged', 'skipped', 'failed', 'removed'] as const;
export type KnowledgePageStatus = (typeof KNOWLEDGE_PAGE_STATUSES)[number];
