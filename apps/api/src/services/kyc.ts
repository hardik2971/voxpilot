import crypto from 'node:crypto';
import path from 'node:path';
import { eq, sql } from 'drizzle-orm';
import { KYC_DEFAULT_REQUIRED_COUNTRIES, type KycNumberType } from '@voxpilot/shared';
import { db } from '../db/client';
import { kycSubmissions, platformSettings, tenants } from '../db/schema';
import { AppError } from '../lib/errors';
import { logger } from '../lib/logger';
import { resolveCredential } from '../providers/credentials';
import { getObject } from './storage';

/**
 * Business verification (KYC) and Twilio Regulatory Compliance.
 * CONTRACT: `assertKycForNumber`, `kycRequiredCountries` and `bundleSidForCountry` are called by
 * number purchase (telephony workstream) — keep their signatures stable.
 */

const SETTINGS_KEY = 'kyc';
let cache: { at: number; countries: string[] } | null = null;

/** Countries whose numbers need an approved verification (platform setting `kyc.requiredCountries`). */
export async function kycRequiredCountries(): Promise<string[]> {
  if (cache && Date.now() - cache.at < 5_000) return cache.countries;
  const [row] = await db.select().from(platformSettings).where(eq(platformSettings.key, SETTINGS_KEY));
  const value = row?.value as { requiredCountries?: unknown } | undefined;
  const list = Array.isArray(value?.requiredCountries) ? (value!.requiredCountries as unknown[]).filter((c): c is string => typeof c === 'string' && /^[A-Z]{2}$/.test(c)) : [...KYC_DEFAULT_REQUIRED_COUNTRIES];
  cache = { at: Date.now(), countries: list };
  return list;
}

export async function setKycRequiredCountries(countries: string[], userId: string | null): Promise<string[]> {
  const list = [...new Set(countries.map((c) => c.trim().toUpperCase()).filter((c) => /^[A-Z]{2}$/.test(c)))].sort();
  const [row] = await db.select().from(platformSettings).where(eq(platformSettings.key, SETTINGS_KEY));
  const value = { ...((row?.value as object) ?? {}), requiredCountries: list };
  await db
    .insert(platformSettings)
    .values({ key: SETTINGS_KEY, value, updatedBy: userId })
    .onConflictDoUpdate({ target: platformSettings.key, set: { value, updatedBy: userId, updatedAt: sql`now()` } });
  cache = null;
  return list;
}

/** Throws a 403 AppError (code `kyc_required`) when buying a number in `country` needs an approved verification. */
export async function assertKycForNumber(tenantId: string, country: string): Promise<void> {
  const cc = String(country ?? '').trim().toUpperCase();
  if (!(await kycRequiredCountries()).includes(cc)) return;
  const [t] = await db.select({ kycStatus: tenants.kycStatus }).from(tenants).where(eq(tenants.id, tenantId));
  if (t?.kycStatus === 'approved') return;
  const state = t?.kycStatus && t.kycStatus !== 'none' ? ` (current status: ${t.kycStatus.replace('_', ' ')})` : '';
  throw new AppError(403, 'kyc_required', `Phone numbers in ${cc} require a verified business identity${state}. Complete Business Verification under Settings → Business Verification first.`, {
    country: cc,
    kycStatus: t?.kycStatus ?? 'none',
    link: '/app/verification',
  });
}

const APPROVED_BUNDLE_STATUSES = ['twilio-approved', 'provisionally-approved'];

/** Approved Twilio regulatory bundle SID for numbers in this country, if any (attach on purchase). */
export async function bundleSidForCountry(tenantId: string, country: string, numberType?: string): Promise<string | null> {
  const [sub] = await db.select({ bundles: kycSubmissions.regulatoryBundles }).from(kycSubmissions).where(eq(kycSubmissions.tenantId, tenantId));
  const cc = String(country ?? '').toUpperCase();
  const approved = (sub?.bundles ?? []).filter((b) => b.country === cc && APPROVED_BUNDLE_STATUSES.includes(b.status));
  const best = (numberType && approved.find((b) => b.numberType === numberType)) || approved[0];
  return best?.sid ?? null;
}

// ---------------------------------------------------------------- Twilio Regulatory Compliance v2

export type RegulatoryBundle = { country: string; numberType: string; provider: string; sid: string; status: string; updatedAt: string };

const NUMBERS_API = 'https://numbers.twilio.com/v2/RegulatoryCompliance';
const NUMBERS_UPLOAD_API = 'https://numbers-upload.twilio.com/v2/RegulatoryCompliance';

interface TwilioCreds {
  accountSid: string;
  authToken: string;
}

export async function twilioRegulatoryCreds(tenantId: string | null): Promise<TwilioCreds | null> {
  const c = await resolveCredential('twilio', tenantId);
  return c?.secrets.accountSid && c.secrets.authToken ? { accountSid: c.secrets.accountSid, authToken: c.secrets.authToken } : null;
}

async function twilio<T = any>(creds: TwilioCreds, method: 'GET' | 'POST', url: string, form?: Record<string, string> | FormData): Promise<T> {
  const headers: Record<string, string> = { authorization: 'Basic ' + Buffer.from(`${creds.accountSid}:${creds.authToken}`).toString('base64') };
  let body: string | FormData | undefined;
  if (form instanceof FormData) body = form;
  else if (form) {
    headers['content-type'] = 'application/x-www-form-urlencoded';
    body = new URLSearchParams(form).toString();
  }
  const res = await fetch(url, { method, headers, body, signal: AbortSignal.timeout(30_000) });
  const text = await res.text();
  let json: any = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    /* non-JSON error page */
  }
  if (!res.ok) throw new AppError(502, 'provider_error', `Twilio regulatory API error (${res.status}): ${String(json.message ?? text).slice(0, 300)}`);
  return json as T;
}

const TWILIO_NUMBER_TYPE: Record<KycNumberType, string> = { local: 'local', mobile: 'mobile', national: 'national', toll_free: 'toll-free' };
const MIME_BY_EXT: Record<string, string> = { '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg' };

/**
 * Creates and submits a regulatory bundle: Regulation lookup → EndUser → Address + SupportingDocuments
 * → Bundle → ItemAssignments → submit for review (Status=pending-review).
 */
export async function createTwilioBundle(creds: TwilioCreds, sub: typeof kycSubmissions.$inferSelect, country: string, numberType: KycNumberType): Promise<RegulatoryBundle> {
  const regs = await twilio(creds, 'GET', `${NUMBERS_API}/Regulations?IsoCountry=${country}&NumberType=${TWILIO_NUMBER_TYPE[numberType]}&EndUserType=business&IncludeConstraints=true&PageSize=20`);
  const regulation = regs.results?.[0];
  if (!regulation?.sid) throw new AppError(422, 'no_regulation', `Twilio has no business regulation for ${numberType.replace('_', '-')} numbers in ${country}`);

  const a = sub.address ?? {};
  const endUser = await twilio(creds, 'POST', `${NUMBERS_API}/EndUsers`, {
    FriendlyName: `${sub.businessName} (VoxPilot ${sub.tenantId.slice(0, 8)})`.slice(0, 120),
    Type: 'business',
    Attributes: JSON.stringify({
      business_name: sub.businessName,
      business_registration_number: sub.registrationNumber,
      business_registration_identifier: sub.registrationNumber,
      business_website: sub.website || undefined,
      first_name: (sub.contact?.name ?? '').split(' ')[0],
      last_name: (sub.contact?.name ?? '').split(' ').slice(1).join(' ') || undefined,
      email: sub.contact?.email,
      phone_number: sub.contact?.phone || undefined,
    }),
  });

  const address = await twilio(creds, 'POST', `https://api.twilio.com/2010-04-01/Accounts/${creds.accountSid}/Addresses.json`, {
    CustomerName: sub.businessName,
    Street: [a.line1, a.line2].filter(Boolean).join(', '),
    City: a.city ?? '',
    Region: a.region || a.city || '',
    PostalCode: a.postalCode ?? '',
    IsoCountry: a.country ?? country,
  });
  const items: string[] = [endUser.sid];
  const addressDoc = await twilio(creds, 'POST', `${NUMBERS_API}/SupportingDocuments`, {
    FriendlyName: `${sub.businessName} address`.slice(0, 120),
    Type: 'business_address',
    Attributes: JSON.stringify({ address_sids: [address.sid] }),
  });
  items.push(addressDoc.sid);

  // Upload the business registration evidence (first matching document) as a file-backed supporting document.
  const reg = sub.documents.find((d) => d.type === 'business_registration') ?? sub.documents[0];
  if (reg) {
    const fd = new FormData();
    fd.set('FriendlyName', `${sub.businessName} registration`.slice(0, 120));
    fd.set('Type', 'commercial_registrar_excerpt');
    fd.set('Attributes', JSON.stringify({ business_name: sub.businessName, document_number: sub.registrationNumber }));
    const buf = await getObject(reg.key);
    fd.set('File', new Blob([new Uint8Array(buf)], { type: MIME_BY_EXT[path.extname(reg.key).toLowerCase()] ?? 'application/pdf' }), reg.name);
    const doc = await twilio(creds, 'POST', `${NUMBERS_UPLOAD_API}/SupportingDocuments`, fd);
    items.push(doc.sid);
  }

  const bundle = await twilio(creds, 'POST', `${NUMBERS_API}/Bundles`, {
    FriendlyName: `${sub.businessName} ${country} ${numberType}`.slice(0, 120),
    Email: sub.contact?.email ?? '',
    RegulationSid: regulation.sid,
    EndUserType: 'business',
  });
  for (const objectSid of items) await twilio(creds, 'POST', `${NUMBERS_API}/Bundles/${bundle.sid}/ItemAssignments`, { ObjectSid: objectSid });
  const submitted = await twilio(creds, 'POST', `${NUMBERS_API}/Bundles/${bundle.sid}`, { Status: 'pending-review' });
  return { country, numberType, provider: 'twilio', sid: bundle.sid, status: submitted.status ?? 'pending-review', updatedAt: new Date().toISOString() };
}

export async function fetchTwilioBundleStatus(creds: TwilioCreds, sid: string): Promise<string> {
  const b = await twilio(creds, 'GET', `${NUMBERS_API}/Bundles/${encodeURIComponent(sid)}`);
  return String(b.status ?? 'unknown');
}

/** Sandbox bundle used when Twilio is not configured: clearly labelled (provider `sandbox`) and auto-approved. */
export function sandboxBundle(country: string, numberType: KycNumberType): RegulatoryBundle {
  return { country, numberType, provider: 'sandbox', sid: `BU${crypto.randomBytes(16).toString('hex')}`, status: 'twilio-approved', updatedAt: new Date().toISOString() };
}

export function logKycError(err: unknown, ctx: Record<string, unknown>) {
  logger.warn({ err: (err as Error).message, ...ctx }, 'kyc regulatory bundle error');
}
