import { useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowLeft, ArrowRight, BadgeCheck, Building2, Clock, ExternalLink, FileText, Globe2, Landmark, MapPin, Pencil, Save, Send, ShieldCheck, Trash2, Upload, UserRound } from 'lucide-react';
import { toast } from 'sonner';
import {
  KYC_BUSINESS_TYPES,
  KYC_BUSINESS_TYPE_LABELS,
  KYC_DOCUMENT_KINDS,
  KYC_DOCUMENT_KIND_LABELS,
  KYC_DOC_EXTENSIONS,
  KYC_DOC_MAX_BYTES,
  KYC_DOC_MAX_COUNT,
  KYC_STATUS_LABELS,
  kycSubmissionSchema,
  type KycStatus,
} from '@voxpilot/shared';
import { API_BASE, ApiError, api, errorMessage, getAccessToken, getSupportGrant, refreshSession } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { fmtBytes, fmtDate, fmtDateTime, fmtRelative, titleCase } from '../../lib/format';
import { Badge, Button, Callout, Card, CardHeader, EmptyState, ErrorState, Field, IconButton, Input, PageHeader, PermissionDenied, Progress, Select, Skeleton, Stepper, useConfirm, type Tone } from '../../components/ui';

// ------------------------------------------------------------------ Types
type DocKind = (typeof KYC_DOCUMENT_KINDS)[number];
type BusinessType = (typeof KYC_BUSINESS_TYPES)[number];
type SubmissionStatus = 'draft' | 'submitted' | 'in_review' | 'approved' | 'rejected';

interface KycAddress {
  line1: string;
  line2: string;
  city: string;
  region: string;
  postalCode: string;
  country: string;
}
interface KycContact {
  name: string;
  email: string;
  phone: string;
}
interface KycDocument {
  id: string;
  key: string;
  name: string;
  type: DocKind;
  mimeType: string;
  sizeBytes: number;
  uploadedAt: string;
  url: string;
  urlExpiresAt: string;
}
interface RegulatoryBundle {
  country: string;
  numberType: string;
  provider: 'twilio' | 'sandbox';
  sid: string;
  status: string;
  updatedAt: string;
  sandbox: boolean;
}
export interface KycSubmission {
  id: string;
  status: SubmissionStatus;
  businessName: string | null;
  businessType: BusinessType | null;
  registrationNumber: string | null;
  taxId: string | null;
  website: string | null;
  address: Partial<KycAddress> | null;
  contact: Partial<KycContact> | null;
  documents: KycDocument[];
  regulatoryBundles: RegulatoryBundle[];
  reviewNotes: string | null;
  reviewedAt: string | null;
  submittedAt: string | null;
  updatedAt: string;
}
interface KycState {
  status: 'none' | 'submitted' | 'in_review' | 'approved' | 'rejected';
  submission: KycSubmission | null;
  canEdit: boolean;
  requiredCountries: string[];
  tenantCountry: string;
}
interface Draft {
  businessName: string;
  businessType: string;
  registrationNumber: string;
  taxId: string;
  website: string;
  address: KycAddress;
  contact: KycContact;
}

// ------------------------------------------------------------------ Countries
const ISO_COUNTRIES =
  'AD AE AF AG AI AL AM AO AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GT GU GW GY HK HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG US UY UZ VA VC VE VG VI VN VU WF WS XK YE YT ZA ZM ZW'.split(' ');

const regionNames = (() => {
  try {
    return new Intl.DisplayNames(['en'], { type: 'region' });
  } catch {
    return null;
  }
})();
export function countryName(code: string | null | undefined) {
  if (!code) return '—';
  try {
    return regionNames?.of(code.toUpperCase()) ?? code.toUpperCase();
  } catch {
    return code.toUpperCase();
  }
}
const COUNTRY_OPTIONS = ISO_COUNTRIES.map((c) => ({ value: c, label: countryName(c) })).sort((a, b) => a.label.localeCompare(b.label));
function flag(code: string) {
  if (!/^[A-Za-z]{2}$/.test(code)) return '';
  return String.fromCodePoint(...code.toUpperCase().split('').map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));
}

// ------------------------------------------------------------------ XHR client (PUT + multipart with upload progress)
/** Mirrors lib/api request(): same auth headers, cookie credentials, single refresh-and-retry on 401. */
export function xhrJson<T>(method: string, path: string, body?: unknown, onProgress?: (fraction: number) => void, retried = false): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(method, `${API_BASE}${path}`);
    xhr.withCredentials = true;
    xhr.setRequestHeader('x-requested-with', 'voxpilot');
    const token = getAccessToken();
    if (token) xhr.setRequestHeader('authorization', `Bearer ${token}`);
    const grant = getSupportGrant();
    if (grant) xhr.setRequestHeader('x-support-grant', grant);
    const isForm = typeof FormData !== 'undefined' && body instanceof FormData;
    if (body !== undefined && !isForm) xhr.setRequestHeader('content-type', 'application/json');
    if (onProgress && isForm)
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) onProgress(e.loaded / e.total);
      };
    xhr.onerror = () => reject(new ApiError(0, 'network_error', 'Network error — check your connection and try again.'));
    xhr.onabort = () => reject(new ApiError(0, 'aborted', 'Upload cancelled.'));
    xhr.onload = () => {
      if (xhr.status === 401 && !retried) {
        refreshSession()
          .then((s) => (s ? xhrJson<T>(method, path, body, onProgress, true).then(resolve, reject) : reject(new ApiError(401, 'unauthorized', 'Your session has expired. Please sign in again.'))))
          .catch(() => reject(new ApiError(401, 'unauthorized', 'Your session has expired. Please sign in again.')));
        return;
      }
      let data: any;
      try {
        data = xhr.responseText ? JSON.parse(xhr.responseText) : undefined;
      } catch {
        data = undefined;
      }
      if (xhr.status >= 200 && xhr.status < 300) return resolve(data as T);
      const e = data?.error ?? {};
      const fallback = xhr.status === 413 ? `File is too large — the maximum is ${fmtBytes(KYC_DOC_MAX_BYTES)}.` : `Request failed (${xhr.status})`;
      reject(new ApiError(xhr.status, e.code ?? 'error', e.message ?? fallback, e.details));
    };
    xhr.send(body === undefined ? null : isForm ? (body as FormData) : JSON.stringify(body));
  });
}

// ------------------------------------------------------------------ Helpers
const STATUS_TONE: Record<string, Tone> = { none: 'gray', draft: 'gray', submitted: 'blue', in_review: 'amber', approved: 'green', rejected: 'red' };

export function KycStatusBadge({ status }: { status: string | null | undefined }) {
  const s = (status ?? 'none') as KycStatus;
  return (
    <Badge tone={STATUS_TONE[s] ?? 'gray'} dot icon={s === 'approved' ? BadgeCheck : undefined}>
      {KYC_STATUS_LABELS[s] ?? titleCase(s)}
    </Badge>
  );
}

const BUNDLE_TONE: Record<string, Tone> = { 'twilio-approved': 'green', approved: 'green', 'pending-review': 'amber', 'in-review': 'amber', pending: 'amber', draft: 'gray', 'twilio-rejected': 'red', rejected: 'red', failed: 'red' };
export function BundleStatusBadge({ status }: { status: string }) {
  const key = (status ?? '').toLowerCase().replace(/_/g, '-');
  return (
    <Badge tone={BUNDLE_TONE[key] ?? 'blue'} dot>
      {titleCase(key.replace(/^twilio-/, ''))}
    </Badge>
  );
}

const EXT_ACCEPT = [...KYC_DOC_EXTENSIONS, 'application/pdf', 'image/png', 'image/jpeg'].join(',');

function toDraft(s: KycSubmission | null, tenantCountry: string): Draft {
  return {
    businessName: s?.businessName ?? '',
    businessType: s?.businessType ?? '',
    registrationNumber: s?.registrationNumber ?? '',
    taxId: s?.taxId ?? '',
    website: s?.website ?? '',
    address: {
      line1: s?.address?.line1 ?? '',
      line2: s?.address?.line2 ?? '',
      city: s?.address?.city ?? '',
      region: s?.address?.region ?? '',
      postalCode: s?.address?.postalCode ?? '',
      country: (s?.address?.country || tenantCountry || '').toUpperCase(),
    },
    contact: { name: s?.contact?.name ?? '', email: s?.contact?.email ?? '', phone: s?.contact?.phone ?? '' },
  };
}

function toBody(d: Draft) {
  const { businessType, ...rest } = d;
  return { ...rest, ...(businessType ? { businessType } : {}), address: { ...d.address, country: d.address.country.toUpperCase() } };
}

const FIELD_META: Record<string, { label: string; step: number }> = {
  businessName: { label: 'Legal business name', step: 0 },
  businessType: { label: 'Business type', step: 0 },
  registrationNumber: { label: 'Registration number', step: 0 },
  taxId: { label: 'Tax ID', step: 0 },
  website: { label: 'Website', step: 0 },
  'address.line1': { label: 'Address line 1', step: 1 },
  'address.line2': { label: 'Address line 2', step: 1 },
  'address.city': { label: 'City', step: 1 },
  'address.region': { label: 'State / region', step: 1 },
  'address.postalCode': { label: 'Postal code', step: 1 },
  'address.country': { label: 'Country', step: 1 },
  'contact.name': { label: 'Contact name', step: 2 },
  'contact.email': { label: 'Contact email', step: 2 },
  'contact.phone': { label: 'Contact phone', step: 2 },
};

function validate(d: Draft) {
  const r = kycSubmissionSchema.safeParse({ ...toBody(d), businessType: d.businessType || undefined });
  if (r.success) return [] as { path: string; label: string; step: number; message: string }[];
  const seen = new Set<string>();
  return r.error.issues
    .map((i) => {
      const path = i.path.join('.');
      const meta = FIELD_META[path] ?? { label: titleCase(path), step: 0 };
      return { path, label: meta.label, step: meta.step, message: i.message };
    })
    .filter((i) => (seen.has(i.path) ? false : (seen.add(i.path), true)));
}

const STEPS = ['Business', 'Address', 'Contact', 'Documents', 'Review'];

// ------------------------------------------------------------------ Shared display pieces
function SummaryRow({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="grid grid-cols-1 gap-0.5 py-1.5 text-sm sm:grid-cols-[180px_minmax(0,1fr)] sm:gap-3">
      <dt className="text-ink-500">{label}</dt>
      <dd className="min-w-0 break-words font-medium text-ink-900">{value || <span className="font-normal text-ink-400">Not provided</span>}</dd>
    </div>
  );
}

function SummarySection({ title, icon: Icon, onEdit, children }: { title: string; icon: typeof Building2; onEdit?: () => void; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-ink-200 p-4">
      <div className="mb-1 flex items-center justify-between gap-2">
        <h4 className="flex items-center gap-2 text-sm font-semibold text-ink-900">
          <Icon size={15} className="text-ink-400" aria-hidden /> {title}
        </h4>
        {onEdit && (
          <Button size="xs" variant="ghost" icon={Pencil} onClick={onEdit}>
            Edit
          </Button>
        )}
      </div>
      <dl>{children}</dl>
    </section>
  );
}

export function KycDetails({ s, onEdit }: { s: Pick<KycSubmission, 'businessName' | 'businessType' | 'registrationNumber' | 'taxId' | 'website' | 'address' | 'contact'>; onEdit?: (step: number) => void }) {
  const a = s.address ?? {};
  return (
    <div className="space-y-3">
      <SummarySection title="Business" icon={Building2} onEdit={onEdit && (() => onEdit(0))}>
        <SummaryRow label="Legal name" value={s.businessName} />
        <SummaryRow label="Business type" value={s.businessType ? KYC_BUSINESS_TYPE_LABELS[s.businessType] ?? s.businessType : null} />
        <SummaryRow label="Registration no." value={s.registrationNumber} />
        <SummaryRow label="Tax ID" value={s.taxId} />
        <SummaryRow label="Website" value={s.website ? <span className="break-all">{s.website}</span> : null} />
      </SummarySection>
      <SummarySection title="Registered address" icon={MapPin} onEdit={onEdit && (() => onEdit(1))}>
        <SummaryRow
          label="Address"
          value={
            a.line1 ? (
              <span className="whitespace-pre-line">
                {[a.line1, a.line2, [a.city, a.region, a.postalCode].filter(Boolean).join(', ')].filter(Boolean).join('\n')}
              </span>
            ) : null
          }
        />
        <SummaryRow label="Country" value={a.country ? `${flag(a.country)} ${countryName(a.country)}` : null} />
      </SummarySection>
      <SummarySection title="Authorised contact" icon={UserRound} onEdit={onEdit && (() => onEdit(2))}>
        <SummaryRow label="Name" value={s.contact?.name} />
        <SummaryRow label="Email" value={s.contact?.email ? <span className="break-all">{s.contact.email}</span> : null} />
        <SummaryRow label="Phone" value={s.contact?.phone} />
      </SummarySection>
    </div>
  );
}

export function DocumentList({ docs, onDelete, deleting, onExpired }: { docs: KycDocument[]; onDelete?: (d: KycDocument) => void; deleting?: string | null; onExpired?: () => Promise<KycDocument[] | undefined> }) {
  if (!docs.length) return <p className="rounded-xl border border-dashed border-ink-200 px-4 py-6 text-center text-sm text-ink-500">No documents uploaded.</p>;
  const open = async (e: MouseEvent, d: KycDocument) => {
    if (!onExpired || !d.urlExpiresAt || new Date(d.urlExpiresAt).getTime() > Date.now() + 5_000) return;
    // Signed link expired — fetch a fresh one before opening.
    e.preventDefault();
    const win = window.open('about:blank', '_blank');
    if (win) win.opener = null;
    const fresh = (await onExpired())?.find((x) => x.id === d.id);
    if (fresh?.url && win) win.location.href = fresh.url;
    else {
      win?.close();
      toast.error('Could not open the document. Please try again.');
    }
  };
  return (
    <ul className="divide-y divide-ink-100 rounded-xl border border-ink-200">
      {docs.map((d) => (
        <li key={d.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
          <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-brand-50 text-brand-700">
            <FileText size={17} aria-hidden />
          </span>
          <div className="min-w-0 flex-1">
            <div className="break-all text-sm font-medium text-ink-900">{d.name}</div>
            <div className="text-xs text-ink-500">
              {KYC_DOCUMENT_KIND_LABELS[d.type] ?? titleCase(d.type)} · {fmtBytes(d.sizeBytes)} · {fmtRelative(d.uploadedAt)}
            </div>
          </div>
          <div className="flex items-center gap-1">
            <a href={d.url} target="_blank" rel="noreferrer noopener" onClick={(e) => open(e, d)} className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-ink-200 bg-white px-3 text-sm font-medium text-ink-800 shadow-xs hover:bg-ink-50" aria-label={`View ${d.name}`}>
              View <ExternalLink size={13} aria-hidden />
            </a>
            {onDelete && <IconButton icon={Trash2} label={`Delete ${d.name}`} size="sm" className="hover:!text-red-600" disabled={deleting === d.id} onClick={() => onDelete(d)} />}
          </div>
        </li>
      ))}
    </ul>
  );
}

// ------------------------------------------------------------------ Status banner
function StatusBanner({ data, canManage, onReopen, reopening }: { data: KycState; canManage: boolean; onReopen: () => void; reopening: boolean }) {
  const sub = data.submission;
  const subStatus = sub?.status ?? 'draft';
  const reopenBtn =
    canManage && !data.canEdit && sub && ['approved', 'submitted', 'rejected'].includes(sub.status) ? (
      <Button size="sm" variant="outline" icon={Pencil} loading={reopening} onClick={onReopen}>
        Update details
      </Button>
    ) : undefined;

  if (data.status === 'approved' && subStatus === 'approved')
    return (
      <Callout tone="green" icon={ShieldCheck} title="Verified" action={reopenBtn}>
        Your business identity is verified{sub?.reviewedAt ? ` (approved ${fmtDate(sub.reviewedAt)})` : ''}. You can buy numbers in every country that requires verification.
      </Callout>
    );
  if (data.status === 'approved' && subStatus === 'draft')
    return (
      <Callout tone="green" icon={ShieldCheck} title="Verified — updating details">
        Your existing verification stays valid while you edit. Re-submit when you are done; the new details are reviewed before they replace the approved ones.
      </Callout>
    );
  if (subStatus === 'rejected')
    return (
      <Callout tone="red" icon={AlertTriangle} title="Changes requested" action={reopenBtn}>
        {sub?.reviewNotes ? <span className="whitespace-pre-line">{sub.reviewNotes}</span> : 'Our compliance team needs more information. Update your details and re-submit.'}
      </Callout>
    );
  if (subStatus === 'in_review')
    return (
      <Callout tone="amber" icon={Clock} title="In review">
        Our compliance team is reviewing your submission{sub?.submittedAt ? ` from ${fmtDate(sub.submittedAt)}` : ''}. Details are locked until the review is complete.
      </Callout>
    );
  if (subStatus === 'submitted')
    return (
      <Callout tone="blue" icon={Send} title="Submitted" action={reopenBtn}>
        Submitted {sub?.submittedAt ? fmtRelative(sub.submittedAt) : ''} — reviews usually complete within 1–2 business days. We’ll email you when there’s an update.
      </Callout>
    );
  if (sub)
    return (
      <Callout tone="brand" icon={Pencil} title="Draft in progress">
        Your details are saved as a draft. Complete every step and submit for review.
      </Callout>
    );
  return (
    <Callout tone="brand" icon={Landmark} title="Not started">
      Verify your business once to buy phone numbers in regulated countries.
    </Callout>
  );
}

// ------------------------------------------------------------------ Wizard
function KycWizard({ data, onSaved }: { data: KycState; onSaved: (s: KycState) => void }) {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const sub = data.submission;
  const [step, setStep] = useState(0);
  const [draft, setDraft] = useState<Draft>(() => toDraft(sub, data.tenantCountry));
  const [dirty, setDirty] = useState(false);
  const [docKind, setDocKind] = useState<DocKind>('business_registration');
  const [file, setFile] = useState<File | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const docs = sub?.documents ?? [];

  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => {
    setDraft((d) => ({ ...d, [k]: v }));
    setDirty(true);
  };
  const setAddr = (k: keyof KycAddress, v: string) => set('address', { ...draft.address, [k]: v });
  const setContact = (k: keyof KycContact, v: string) => set('contact', { ...draft.contact, [k]: v });

  const handleLocked = (e: unknown) => {
    if (e instanceof ApiError && e.code === 'kyc_locked') qc.invalidateQueries({ queryKey: ['kyc'] });
    toast.error(errorMessage(e));
  };

  const save = useMutation({
    mutationFn: () => xhrJson<KycState>('PUT', '/kyc', toBody(draft)),
    onSuccess: (r) => {
      onSaved(r);
      setDirty(false);
    },
    onError: handleLocked,
  });
  const saveDraft = async (quiet = false) => {
    try {
      await save.mutateAsync();
      if (!quiet) toast.success('Draft saved');
      return true;
    } catch {
      return false;
    }
  };
  const go = async (to: number) => {
    if (dirty && !(await saveDraft(true))) return;
    setStep(to);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const upload = async () => {
    if (!file) return;
    const ext = `.${file.name.split('.').pop()?.toLowerCase() ?? ''}`;
    if (!(KYC_DOC_EXTENSIONS as readonly string[]).includes(ext)) return setFileError(`Unsupported file type. Upload ${KYC_DOC_EXTENSIONS.join(', ')}.`);
    if (file.size > KYC_DOC_MAX_BYTES) return setFileError(`File is ${fmtBytes(file.size)} — the maximum is ${fmtBytes(KYC_DOC_MAX_BYTES)}.`);
    if (docs.length >= KYC_DOC_MAX_COUNT) return setFileError(`You can upload at most ${KYC_DOC_MAX_COUNT} documents.`);
    // Persist unsaved form edits first so the upload response doesn't overwrite them visually.
    if (dirty && !(await saveDraft(true))) return;
    const form = new FormData();
    form.append('type', docKind);
    form.append('file', file);
    setProgress(0);
    setFileError(null);
    try {
      const r = await xhrJson<KycState>('POST', '/kyc/documents', form, setProgress);
      onSaved(r);
      setFile(null);
      if (fileRef.current) fileRef.current.value = '';
      toast.success('Document uploaded');
    } catch (e) {
      setFileError(errorMessage(e));
    } finally {
      setProgress(null);
    }
  };

  const removeDoc = async (d: KycDocument) => {
    if (!(await confirm({ title: `Delete “${d.name}”?`, message: 'The file is permanently removed from your submission.', confirmLabel: 'Delete', tone: 'danger' }))) return;
    setDeleting(d.id);
    try {
      onSaved(await api.delete<KycState>(`/kyc/documents/${d.id}`));
      toast.success('Document deleted');
    } catch (e) {
      handleLocked(e);
    } finally {
      setDeleting(null);
    }
  };

  const refreshDocs = async () => (await qc.fetchQuery({ queryKey: ['kyc'], queryFn: () => api.get<KycState>('/kyc'), staleTime: 0 })).submission?.documents;

  const issues = useMemo(() => validate(draft), [draft]);
  const submit = useMutation({
    mutationFn: async () => {
      if (dirty) await xhrJson<KycState>('PUT', '/kyc', toBody(draft));
      return api.post<KycState>('/kyc/submit');
    },
    onSuccess: (r) => {
      setDirty(false);
      onSaved(r);
      qc.invalidateQueries({ queryKey: ['tenant-current'] });
      toast.success('Submitted for review');
    },
    onError: handleLocked,
  });

  const kindsUploaded = new Set(docs.map((d) => d.type));

  return (
    <Card>
      <CardHeader icon={Building2} title="Verification details" description="Provide your registered business details exactly as they appear on your official documents." />
      <div className="mb-6">
        <Stepper steps={STEPS} current={step} />
        <p className="mt-2 text-sm font-medium text-ink-700 sm:hidden">
          Step {step + 1} of {STEPS.length}: {STEPS[step]}
        </p>
      </div>

      {step === 0 && (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Legal business name" required htmlFor="kyc-name" className="sm:col-span-2">
            <Input id="kyc-name" value={draft.businessName} onChange={(e) => set('businessName', e.target.value)} autoComplete="organization" placeholder="Acme Holdings Ltd" />
          </Field>
          <Field label="Business type" required htmlFor="kyc-type">
            <Select id="kyc-type" value={draft.businessType} onChange={(e) => set('businessType', e.target.value)}>
              <option value="">Select a type…</option>
              {KYC_BUSINESS_TYPES.map((t) => (
                <option key={t} value={t}>
                  {KYC_BUSINESS_TYPE_LABELS[t]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Registration number" required htmlFor="kyc-reg" hint="Company / trade register number.">
            <Input id="kyc-reg" value={draft.registrationNumber} onChange={(e) => set('registrationNumber', e.target.value)} placeholder="e.g. 12345678" />
          </Field>
          <Field label="Tax ID" htmlFor="kyc-tax" hint="VAT, EIN, GST or equivalent, if applicable.">
            <Input id="kyc-tax" value={draft.taxId} onChange={(e) => set('taxId', e.target.value)} />
          </Field>
          <Field label="Website" htmlFor="kyc-web">
            <Input id="kyc-web" type="url" value={draft.website} onChange={(e) => set('website', e.target.value)} placeholder="https://example.com" autoComplete="url" />
          </Field>
        </div>
      )}

      {step === 1 && (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Address line 1" required htmlFor="kyc-l1" className="sm:col-span-2">
            <Input id="kyc-l1" value={draft.address.line1} onChange={(e) => setAddr('line1', e.target.value)} autoComplete="address-line1" />
          </Field>
          <Field label="Address line 2" htmlFor="kyc-l2" className="sm:col-span-2">
            <Input id="kyc-l2" value={draft.address.line2} onChange={(e) => setAddr('line2', e.target.value)} autoComplete="address-line2" />
          </Field>
          <Field label="City" required htmlFor="kyc-city">
            <Input id="kyc-city" value={draft.address.city} onChange={(e) => setAddr('city', e.target.value)} autoComplete="address-level2" />
          </Field>
          <Field label="State / region" htmlFor="kyc-region">
            <Input id="kyc-region" value={draft.address.region} onChange={(e) => setAddr('region', e.target.value)} autoComplete="address-level1" />
          </Field>
          <Field label="Postal code" htmlFor="kyc-zip">
            <Input id="kyc-zip" value={draft.address.postalCode} onChange={(e) => setAddr('postalCode', e.target.value)} autoComplete="postal-code" />
          </Field>
          <Field label="Country" required htmlFor="kyc-country">
            <Select id="kyc-country" value={draft.address.country} onChange={(e) => setAddr('country', e.target.value)}>
              <option value="">Select a country…</option>
              {COUNTRY_OPTIONS.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </Select>
          </Field>
        </div>
      )}

      {step === 2 && (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Full name" required htmlFor="kyc-cname" hint="An authorised representative of the business." className="sm:col-span-2">
            <Input id="kyc-cname" value={draft.contact.name} onChange={(e) => setContact('name', e.target.value)} autoComplete="name" />
          </Field>
          <Field label="Email" required htmlFor="kyc-cemail">
            <Input id="kyc-cemail" type="email" value={draft.contact.email} onChange={(e) => setContact('email', e.target.value)} autoComplete="email" />
          </Field>
          <Field label="Phone" htmlFor="kyc-cphone">
            <Input id="kyc-cphone" type="tel" value={draft.contact.phone} onChange={(e) => setContact('phone', e.target.value)} autoComplete="tel" placeholder="+44 20 7946 0958" />
          </Field>
        </div>
      )}

      {step === 3 && (
        <div className="space-y-5">
          <p className="text-sm text-ink-600">
            Upload at least one document. A business registration certificate and proof of address are usually required. PDF, PNG or JPEG, up to {fmtBytes(KYC_DOC_MAX_BYTES)} each, maximum {KYC_DOC_MAX_COUNT} files.
          </p>
          <div className="rounded-xl border border-ink-200 bg-ink-50/50 p-4">
            <div className="grid gap-3 md:grid-cols-[240px_minmax(0,1fr)_auto] md:items-end">
              <Field label="Document type" htmlFor="kyc-doc-kind">
                <Select id="kyc-doc-kind" value={docKind} onChange={(e) => setDocKind(e.target.value as DocKind)} disabled={progress !== null}>
                  {KYC_DOCUMENT_KINDS.map((k) => (
                    <option key={k} value={k}>
                      {KYC_DOCUMENT_KIND_LABELS[k]}
                      {kindsUploaded.has(k) ? ' ✓' : ''}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="File" htmlFor="kyc-doc-file">
                <input
                  ref={fileRef}
                  id="kyc-doc-file"
                  type="file"
                  accept={EXT_ACCEPT}
                  disabled={progress !== null || docs.length >= KYC_DOC_MAX_COUNT}
                  onChange={(e) => {
                    setFile(e.target.files?.[0] ?? null);
                    setFileError(null);
                  }}
                  className="block w-full min-w-0 text-sm text-ink-700 file:mr-3 file:rounded-lg file:border-0 file:bg-brand-50 file:px-3 file:py-2 file:text-sm file:font-medium file:text-brand-700 hover:file:bg-brand-100"
                />
              </Field>
              <Button icon={Upload} onClick={upload} disabled={!file || docs.length >= KYC_DOC_MAX_COUNT} loading={progress !== null}>
                Upload
              </Button>
            </div>
            {progress !== null && (
              <div className="mt-3" role="status" aria-live="polite">
                <div className="mb-1 flex justify-between text-xs text-ink-500">
                  <span className="min-w-0 truncate">Uploading {file?.name}</span>
                  <span>{Math.round(progress * 100)}%</span>
                </div>
                <Progress value={progress} />
              </div>
            )}
            {fileError && <p className="mt-2 text-xs font-medium text-red-600">{fileError}</p>}
          </div>
          <div>
            <div className="mb-2 text-sm font-semibold text-ink-900">
              Uploaded documents ({docs.length}/{KYC_DOC_MAX_COUNT})
            </div>
            <DocumentList docs={docs} onDelete={removeDoc} deleting={deleting} onExpired={refreshDocs} />
          </div>
        </div>
      )}

      {step === 4 && (
        <div className="space-y-4">
          {issues.length > 0 || docs.length === 0 ? (
            <Callout tone="amber" icon={AlertTriangle} title="A few things are missing">
              <ul className="mt-1 space-y-0.5">
                {issues.map((i) => (
                  <li key={i.path}>
                    <button type="button" className="text-left underline decoration-dotted underline-offset-2 hover:text-amber-950" onClick={() => setStep(i.step)}>
                      {i.label}
                    </button>
                    : {i.message}
                  </li>
                ))}
                {docs.length === 0 && (
                  <li>
                    <button type="button" className="underline decoration-dotted underline-offset-2" onClick={() => setStep(3)}>
                      Documents
                    </button>
                    : upload at least one document
                  </li>
                )}
              </ul>
            </Callout>
          ) : (
            <Callout tone="green" icon={BadgeCheck} title="Ready to submit">
              Check the details below. Once submitted they are locked until our compliance team completes the review.
            </Callout>
          )}
          <KycDetails s={{ ...draft, businessType: (draft.businessType || null) as BusinessType | null }} onEdit={setStep} />
          <SummarySection title={`Documents (${docs.length})`} icon={FileText} onEdit={() => setStep(3)}>
            <div className="pt-1">
              <DocumentList docs={docs} onExpired={refreshDocs} />
            </div>
          </SummarySection>
        </div>
      )}

      <div className="mt-6 flex flex-wrap items-center justify-between gap-2 border-t border-ink-100 pt-4">
        <div className="flex flex-wrap gap-2">
          {step > 0 && (
            <Button variant="outline" icon={ArrowLeft} onClick={() => go(step - 1)} disabled={save.isPending}>
              Back
            </Button>
          )}
          {step < 4 && (
            <Button variant="ghost" icon={Save} onClick={() => saveDraft()} loading={save.isPending} disabled={!dirty}>
              {dirty ? 'Save draft' : 'Saved'}
            </Button>
          )}
        </div>
        {step < 4 ? (
          <Button iconRight={ArrowRight} onClick={() => go(step + 1)} loading={save.isPending && dirty}>
            Continue
          </Button>
        ) : (
          <Button icon={Send} onClick={() => submit.mutate()} loading={submit.isPending} disabled={issues.length > 0 || docs.length === 0}>
            Submit for review
          </Button>
        )}
      </div>
    </Card>
  );
}

// ------------------------------------------------------------------ Page
export default function Verification() {
  const { can } = useAuth();
  const canView = can('numbers.view') || can('compliance.manage');
  const canManage = can('compliance.manage');
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['kyc'], queryFn: () => api.get<KycState>('/kyc'), enabled: canView });
  const onSaved = (s: KycState) => qc.setQueryData(['kyc'], s);

  const reopen = useMutation({
    mutationFn: () => api.post<KycState>('/kyc/reopen'),
    onSuccess: (r) => {
      onSaved(r);
      toast.success('Submission reopened for editing');
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (!canView)
    return (
      <div>
        <PageHeader title="Business verification" />
        <PermissionDenied what="business verification" />
      </div>
    );

  const data = q.data;
  const sub = data?.submission ?? null;
  const editable = !!data && data.canEdit && canManage;
  const required = data?.requiredCountries ?? [];

  return (
    <div>
      <PageHeader
        title="Business verification"
        description="Regulators in many countries require a verified business identity (KYC) before phone numbers can be assigned to you."
        badge={data && <KycStatusBadge status={data.status === 'approved' ? 'approved' : (sub?.status ?? data.status)} />}
      />
      {q.isLoading ? (
        <div className="space-y-4">
          <Skeleton className="h-16" />
          <Skeleton className="h-40" />
          <Skeleton className="h-96" />
        </div>
      ) : q.error || !data ? (
        <Card>
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        </Card>
      ) : (
        <div className="space-y-6">
          <StatusBanner data={data} canManage={canManage} onReopen={() => reopen.mutate()} reopening={reopen.isPending} />

          <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
            <div className="min-w-0 space-y-6">
              {editable ? (
                <KycWizard key={`${sub?.id ?? 'new'}:${sub?.status ?? 'none'}`} data={data} onSaved={onSaved} />
              ) : sub ? (
                <Card>
                  <CardHeader
                    icon={Building2}
                    title="Submitted details"
                    description={sub.submittedAt ? `Submitted ${fmtDateTime(sub.submittedAt)}${sub.reviewedAt ? ` · reviewed ${fmtDateTime(sub.reviewedAt)}` : ''}` : `Last updated ${fmtDateTime(sub.updatedAt)}`}
                  />
                  <KycDetails s={sub} />
                  <div className="mt-4">
                    <div className="mb-2 text-sm font-semibold text-ink-900">Documents ({sub.documents.length})</div>
                    <DocumentList docs={sub.documents} onExpired={async () => (await q.refetch()).data?.submission?.documents} />
                  </div>
                </Card>
              ) : (
                <Card>
                  <EmptyState icon={Landmark} title="No verification submitted" description={canManage ? 'Start verification to buy numbers in regulated countries.' : 'A workspace admin with compliance permissions can start verification.'} />
                </Card>
              )}
            </div>

            <div className="min-w-0 space-y-6">
              <Card>
                <CardHeader icon={Globe2} title="Where verification is required" />
                <p className="text-sm text-ink-600">Buying numbers in these countries requires an approved verification:</p>
                {required.length ? (
                  <ul className="mt-3 flex flex-wrap gap-1.5" aria-label="Countries requiring verification">
                    {required.map((c) => (
                      <li key={c} className="inline-flex items-center gap-1.5 rounded-lg border border-ink-200 bg-white px-2 py-1 text-xs font-medium text-ink-700" title={c}>
                        <span aria-hidden>{flag(c)}</span>
                        {countryName(c)}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-2 text-sm text-ink-500">No countries currently require verification.</p>
                )}
                <p className="mt-3 text-xs text-ink-500">United States and Canada numbers do not require business verification. Your workspace country: {countryName(data.tenantCountry)}.</p>
              </Card>

              <Card>
                <CardHeader icon={Landmark} title="Regulatory bundles" description="Carrier registrations created from your approved verification." />
                {sub?.regulatoryBundles?.length ? (
                  <ul className="divide-y divide-ink-100">
                    {sub.regulatoryBundles.map((b) => (
                      <li key={b.sid} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5 text-sm font-medium text-ink-900">
                            <span aria-hidden>{flag(b.country)}</span>
                            {countryName(b.country)}
                            <span className="text-ink-500">· {titleCase(b.numberType)}</span>
                            {b.sandbox && <Badge tone="gray">Sandbox</Badge>}
                          </div>
                          <div className="break-all font-mono text-[11px] text-ink-400">{b.sid}</div>
                        </div>
                        <BundleStatusBadge status={b.status} />
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-ink-500">{data.status === 'approved' ? 'Bundles are created by our compliance team when you request numbers in a regulated country.' : 'Bundles are created after your verification is approved.'}</p>
                )}
              </Card>

              <Card>
                <div className="flex items-start gap-3 text-sm text-ink-600">
                  <ShieldCheck size={16} className="mt-0.5 shrink-0 text-ink-400" aria-hidden />
                  <p>Documents are stored encrypted and are only visible to your workspace admins and the VoxPilot compliance team. Links to documents expire after a few minutes.</p>
                </div>
              </Card>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
