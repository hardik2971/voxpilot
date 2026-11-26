import { z } from 'zod';

export const SIP_TRUNK_KINDS = ['custom', 'twilio_byoc', 'openai_sip'] as const;
export type SipTrunkKind = (typeof SIP_TRUNK_KINDS)[number];
export const SIP_TRUNK_KIND_LABELS: Record<SipTrunkKind, string> = {
  custom: 'Custom SIP gateway',
  twilio_byoc: 'Twilio BYOC / Elastic SIP trunk',
  openai_sip: 'OpenAI Realtime SIP',
};

export const sipTrunkSchema = z.object({
  name: z.string().trim().min(2).max(80),
  kind: z.enum(SIP_TRUNK_KINDS).default('custom'),
  host: z.string().trim().min(3).max(253),
  port: z.number().int().min(1).max(65535).default(5060),
  transport: z.enum(['udp', 'tcp', 'tls']).default('udp'),
  username: z.string().trim().max(120).optional().nullable(),
  password: z.string().max(200).optional().nullable(),
  callerId: z.string().max(32).optional().nullable(),
  settings: z.record(z.string(), z.any()).default({}),
});

export const KYC_BUSINESS_TYPES = ['sole_proprietor', 'partnership', 'llc', 'corporation', 'non_profit', 'government'] as const;
export const kycSubmissionSchema = z.object({
  businessName: z.string().trim().min(2).max(200),
  businessType: z.enum(KYC_BUSINESS_TYPES),
  registrationNumber: z.string().trim().min(2).max(80),
  taxId: z.string().trim().max(80).default(''),
  website: z.string().trim().max(300).default(''),
  address: z.object({
    line1: z.string().trim().min(2).max(200),
    line2: z.string().trim().max(200).default(''),
    city: z.string().trim().min(1).max(100),
    region: z.string().trim().max(100).default(''),
    postalCode: z.string().trim().max(20).default(''),
    country: z.string().length(2),
  }),
  contact: z.object({ name: z.string().trim().min(2).max(120), email: z.string().email(), phone: z.string().max(32).default('') }),
});

export const KYC_BUSINESS_TYPE_LABELS: Record<(typeof KYC_BUSINESS_TYPES)[number], string> = {
  sole_proprietor: 'Sole proprietor',
  partnership: 'Partnership',
  llc: 'Limited company (LLC / Ltd / GmbH)',
  corporation: 'Corporation',
  non_profit: 'Non-profit',
  government: 'Government entity',
};

/** Submission lifecycle (kyc_submissions.status). `none` is only used for tenants.kyc_status. */
export const KYC_STATUSES = ['none', 'draft', 'submitted', 'in_review', 'approved', 'rejected'] as const;
export type KycStatus = (typeof KYC_STATUSES)[number];
export const KYC_STATUS_LABELS: Record<KycStatus, string> = {
  none: 'Not started',
  draft: 'Draft',
  submitted: 'Submitted',
  in_review: 'In review',
  approved: 'Verified',
  rejected: 'Changes requested',
};

/** Countries whose regulators require a verified business identity before numbers can be bought (US/CA do not). */
export const KYC_DEFAULT_REQUIRED_COUNTRIES = ['DE', 'FR', 'IT', 'ES', 'NL', 'BE', 'AT', 'AU', 'GB', 'IE', 'IN', 'BR', 'MX', 'JP', 'SG', 'ZA'] as const;

export const KYC_NUMBER_TYPES = ['local', 'mobile', 'national', 'toll_free'] as const;
export type KycNumberType = (typeof KYC_NUMBER_TYPES)[number];

export const KYC_DOCUMENT_KINDS = ['business_registration', 'proof_of_address', 'tax_certificate', 'id_document', 'other'] as const;
export const KYC_DOCUMENT_KIND_LABELS: Record<(typeof KYC_DOCUMENT_KINDS)[number], string> = {
  business_registration: 'Business registration certificate',
  proof_of_address: 'Proof of address (utility bill, lease)',
  tax_certificate: 'Tax registration certificate',
  id_document: "Authorised representative's ID",
  other: 'Other supporting document',
};
export const KYC_DOC_MAX_BYTES = 10 * 1024 * 1024;
export const KYC_DOC_MAX_COUNT = 10;
export const KYC_DOC_EXTENSIONS = ['.pdf', '.png', '.jpg', '.jpeg'] as const;

/** Drafts may be saved partially; submission validates the full kycSubmissionSchema. */
export const kycDraftSchema = kycSubmissionSchema
  .extend({
    address: kycSubmissionSchema.shape.address.partial(),
    contact: kycSubmissionSchema.shape.contact.partial(),
  })
  .partial();

export const kycReviewSchema = z
  .object({ decision: z.enum(['approve', 'reject', 'in_review']), notes: z.string().trim().max(2000).default('') })
  .refine((v) => v.decision !== 'reject' || v.notes.length >= 5, { message: 'Explain what needs to change (notes are required when rejecting)', path: ['notes'] });

export const kycBundleSchema = z.object({
  country: z.string().trim().length(2).transform((c) => c.toUpperCase()),
  numberType: z.enum(KYC_NUMBER_TYPES).default('local'),
});
