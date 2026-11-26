import { useCallback, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Papa from 'papaparse';
import { toast } from 'sonner';
import { AlertTriangle, ArrowLeft, ArrowRight, Ban, CheckCircle2, Copy, Download, FileSpreadsheet, FileUp, HelpCircle, ShieldAlert, Upload, UserPlus, XCircle } from 'lucide-react';
import { CONSENT_STATUSES } from '@voxpilot/shared';
import { api, errorMessage } from '../../../lib/api';
import { useTenant } from '../../../lib/hooks';
import { cn, fmtDateTime, formatNumber, titleCase } from '../../../lib/format';
import { Badge, Button, Callout, Card, CardHeader, DataTable, EmptyState, Field, Input, PageHeader, Select, Spinner, Stepper } from '../../../components/ui';

const FIELDS: { key: string; label: string; guess: RegExp; required?: boolean }[] = [
  { key: 'phone', label: 'Phone', guess: /^(phone|mobile|cell|tel|telephone|phone.?number|number|whatsapp)$/i, required: true },
  { key: 'firstName', label: 'First name', guess: /^(first.?name|given.?name|first|fname)$/i },
  { key: 'lastName', label: 'Last name', guess: /^(last.?name|surname|family.?name|last|lname)$/i },
  { key: 'name', label: 'Full name', guess: /^(name|full.?name|contact.?name)$/i },
  { key: 'email', label: 'Email', guess: /^(e.?mail|email.?address)$/i },
  { key: 'company', label: 'Company', guess: /^(company|organisation|organization|business|account)$/i },
  { key: 'tags', label: 'Tags', guess: /^(tags?|labels?|segments?)$/i },
  { key: 'timezone', label: 'Timezone', guess: /^(time.?zone|tz)$/i },
  { key: 'country', label: 'Country (ISO code)', guess: /^(country|country.?code)$/i },
  { key: 'consent', label: 'Consent (yes/no)', guess: /^(consent|opt.?in|opted.?in|permission|marketing.?consent)$/i },
];

interface Totals {
  rows: number;
  valid: number;
  created: number;
  updated: number;
  duplicates: number;
  invalid: number;
  suppressed: number;
  consentUnknown: number;
}
interface ImportResult {
  dryRun?: boolean;
  id?: string;
  totals: Totals;
  issues: { row: number; reason: string; value?: string }[];
  preview?: Record<string, any>[];
}

const SAMPLE = `First Name,Last Name,Phone,Email,Company,Tags,Opt In
Avery,Johnson,+1 415 555 0101,avery.johnson@example.com,Harbor Coffee Co.,website-lead;homeowner,yes
Jordan,Patel,(512) 555-0102,jordan.patel@example.com,,referral,yes
Casey,Nguyen,+1 212 555 0103,casey.nguyen@example.com,Northstar Fitness,webinar,
Riley,Garcia,305-555-0104,riley.garcia@example.com,,facebook-ads,no
`;

function downloadSample() {
  const blob = new Blob([SAMPLE], { type: 'text/csv' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'voxpilot-contacts-sample.csv';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function TotalTile({ label, value, tone, icon: Icon, hint }: { label: string; value: number; tone: string; icon: typeof CheckCircle2; hint?: string }) {
  return (
    <div className="rounded-2xl border border-ink-200/70 bg-white p-4">
      <div className="flex items-center gap-2 text-xs font-medium text-ink-500">
        <span className={cn('inline-flex h-7 w-7 items-center justify-center rounded-lg', tone)}>
          <Icon size={15} />
        </span>
        {label}
      </div>
      <div className="mt-2 font-display text-2xl font-bold text-ink-950">{formatNumber(value)}</div>
      {hint && <div className="mt-0.5 text-[11px] text-ink-400">{hint}</div>}
    </div>
  );
}

export default function ContactImport() {
  const nav = useNavigate();
  const qc = useQueryClient();
  const { data: tenant } = useTenant();
  const [step, setStep] = useState(0);
  const [file, setFile] = useState<{ name: string; text: string; headers: string[]; rows: Record<string, string>[]; count: number } | null>(null);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [custom, setCustom] = useState<{ col: string; key: string }[]>([]);
  const [opts, setOpts] = useState({ defaultCountry: '', defaultConsent: 'unknown', consentSource: '', duplicateStrategy: 'skip', tags: '' });
  const [drag, setDrag] = useState(false);
  const [preview, setPreview] = useState<ImportResult | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const recent = useQuery({ queryKey: ['contact-imports'], queryFn: () => api.get<{ items: any[] }>('/contacts/imports') });

  const readFile = useCallback((f: File) => {
    if (!/\.csv$/i.test(f.name) && f.type !== 'text/csv') return toast.error('Please choose a .csv file');
    if (f.size > 15 * 1024 * 1024) return toast.error('CSV files must be under 15 MB');
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result ?? '');
      const parsed = Papa.parse<Record<string, string>>(text, { header: true, skipEmptyLines: 'greedy', transformHeader: (h) => h.trim() });
      const headers = (parsed.meta.fields ?? []).filter(Boolean);
      if (!headers.length || !parsed.data.length) return toast.error('No rows found in that file');
      const m: Record<string, string> = {};
      for (const fld of FIELDS) {
        const hit = headers.find((h) => fld.guess.test(h.trim()));
        if (hit) m[fld.key] = hit;
      }
      setMapping(m);
      setCustom([]);
      setFile({ name: f.name, text, headers, rows: parsed.data.slice(0, 5), count: parsed.data.length });
      setPreview(null);
      setResult(null);
      setStep(1);
    };
    reader.readAsText(f);
  }, []);

  const usedCols = useMemo(() => new Set([...Object.values(mapping), ...custom.map((c) => c.col)].filter(Boolean)), [mapping, custom]);
  const unmapped = file?.headers.filter((h) => !usedCols.has(h)) ?? [];

  const payload = (dryRun: boolean) => {
    const m: Record<string, string> = {};
    for (const [k, v] of Object.entries(mapping)) if (v) m[k] = v;
    for (const c of custom) if (c.col && c.key.trim()) m[`custom:${c.key.trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_')}`] = c.col;
    return {
      fileName: file!.name,
      csv: file!.text,
      mapping: m,
      defaultCountry: opts.defaultCountry || tenant?.country || 'US',
      defaultConsent: opts.defaultConsent,
      consentSource: opts.consentSource,
      duplicateStrategy: opts.duplicateStrategy,
      tags: opts.tags.split(',').map((t) => t.trim()).filter(Boolean),
      dryRun,
    };
  };

  const validate = useMutation({
    mutationFn: () => api.post<ImportResult>('/contacts/imports', payload(true)),
    onSuccess: (r) => {
      setPreview(r);
      setStep(2);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const commit = useMutation({
    mutationFn: () => api.post<ImportResult>('/contacts/imports', payload(false)),
    onSuccess: (r) => {
      setResult(r);
      setStep(3);
      toast.success(`Imported ${formatNumber(r.totals.created)} new contacts`);
      qc.invalidateQueries({ queryKey: ['contacts'] });
      qc.invalidateQueries({ queryKey: ['contact-imports'] });
      qc.invalidateQueries({ queryKey: ['contact-tags'] });
      qc.invalidateQueries({ queryKey: ['tenant-current'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const t = (result ?? preview)?.totals;

  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        title="Import contacts"
        description="Upload a CSV, map columns, review validation and import. Malformed numbers are rejected, unknown consent is flagged, and do-not-call numbers are never dialed."
        breadcrumbs={[{ label: 'Contacts', to: '/app/contacts' }, { label: 'Import' }]}
        actions={
          <Button variant="outline" icon={Download} onClick={downloadSample}>
            Sample CSV
          </Button>
        }
      />
      <Card className="mb-6">
        <Stepper steps={['Upload', 'Map columns', 'Validate', 'Import']} current={step} />
      </Card>

      {step === 0 && (
        <Card>
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDrag(true);
            }}
            onDragLeave={() => setDrag(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDrag(false);
              const f = e.dataTransfer.files?.[0];
              if (f) readFile(f);
            }}
            onClick={() => inputRef.current?.click()}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => e.key === 'Enter' && inputRef.current?.click()}
            className={cn('flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed px-6 py-16 text-center transition', drag ? 'border-brand-500 bg-brand-50' : 'border-ink-200 hover:border-brand-300 hover:bg-brand-50/40')}
          >
            <span className="mb-4 inline-flex h-16 w-16 items-center justify-center rounded-2xl bg-gradient-to-br from-brand-500 to-accent-500 text-white shadow-[var(--shadow-glow)]">
              <FileUp size={28} />
            </span>
            <div className="text-lg font-semibold text-ink-900">Drop your CSV here, or click to browse</div>
            <p className="mt-1 max-w-md text-sm text-ink-500">Up to 50,000 rows and 15 MB. The first row must contain column headers. A phone column is required.</p>
            <input ref={inputRef} type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => e.target.files?.[0] && readFile(e.target.files[0])} />
          </div>
          <div className="mt-5 grid gap-3 sm:grid-cols-3">
            {[
              { icon: CheckCircle2, t: 'E.164 normalization', d: 'Numbers in any format are converted and validated per country.' },
              { icon: ShieldAlert, t: 'Consent-aware', d: 'Missing consent is flagged, never assumed. Campaigns skip it by default.' },
              { icon: Ban, t: 'DNC protection', d: 'Suppressed numbers are imported but can never be dialed.' },
            ].map((x) => (
              <div key={x.t} className="flex gap-3 rounded-xl bg-ink-50 p-3.5">
                <x.icon size={18} className="mt-0.5 shrink-0 text-brand-600" />
                <div>
                  <div className="text-sm font-semibold text-ink-800">{x.t}</div>
                  <div className="text-xs text-ink-500">{x.d}</div>
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      {step === 1 && file && (
        <div className="space-y-5">
          <Card>
            <CardHeader icon={FileSpreadsheet} title={file.name} description={`${formatNumber(file.count)} rows · ${file.headers.length} columns`} actions={<Button size="sm" variant="ghost" onClick={() => setStep(0)}>Choose another file</Button>} />
            <div className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
              {FIELDS.map((fld) => (
                <Field key={fld.key} label={fld.label} required={fld.required} htmlFor={`map-${fld.key}`}>
                  <Select id={`map-${fld.key}`} value={mapping[fld.key] ?? ''} invalid={fld.required && !mapping[fld.key]} onChange={(e) => setMapping((m) => ({ ...m, [fld.key]: e.target.value }))}>
                    <option value="">— Not mapped —</option>
                    {file.headers.map((h) => (
                      <option key={h} value={h}>
                        {h}
                      </option>
                    ))}
                  </Select>
                </Field>
              ))}
            </div>
            <div className="mt-6 border-t border-ink-100 pt-5">
              <div className="mb-2 flex items-center justify-between">
                <div>
                  <div className="text-sm font-semibold text-ink-800">Custom fields</div>
                  <p className="text-xs text-ink-500">Keep extra columns (e.g. monthly bill, roof type) as custom fields your agents and workflows can use.</p>
                </div>
                <Button size="sm" variant="outline" disabled={!unmapped.length} onClick={() => setCustom((c) => [...c, { col: unmapped[0] ?? '', key: (unmapped[0] ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '_') }])}>
                  Add custom field
                </Button>
              </div>
              {custom.map((c, i) => (
                <div key={i} className="mt-2 grid grid-cols-[1fr_1fr_auto] gap-2">
                  <Select aria-label="Column" value={c.col} onChange={(e) => setCustom((cs) => cs.map((x, j) => (j === i ? { ...x, col: e.target.value } : x)))}>
                    {file.headers.map((h) => (
                      <option key={h} value={h}>
                        {h}
                      </option>
                    ))}
                  </Select>
                  <Input aria-label="Field key" value={c.key} onChange={(e) => setCustom((cs) => cs.map((x, j) => (j === i ? { ...x, key: e.target.value } : x)))} placeholder="field_key" />
                  <Button variant="ghost" icon={XCircle} aria-label="Remove" onClick={() => setCustom((cs) => cs.filter((_, j) => j !== i))} />
                </div>
              ))}
            </div>
          </Card>
          <Card>
            <CardHeader title="Import options" description="Defaults apply when a row has no value for the field." />
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <Field label="Default country" hint="Used to parse numbers without a country code" htmlFor="opt-country">
                <Input id="opt-country" maxLength={2} value={opts.defaultCountry} placeholder={tenant?.country ?? 'US'} onChange={(e) => setOpts((o) => ({ ...o, defaultCountry: e.target.value.toUpperCase() }))} />
              </Field>
              <Field label="Default consent" hint="Only choose granted if you hold evidence" htmlFor="opt-consent">
                <Select id="opt-consent" value={opts.defaultConsent} onChange={(e) => setOpts((o) => ({ ...o, defaultConsent: e.target.value }))}>
                  {CONSENT_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {titleCase(s)}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Consent source" htmlFor="opt-src">
                <Input id="opt-src" value={opts.consentSource} placeholder="e.g. Website form opt-in" onChange={(e) => setOpts((o) => ({ ...o, consentSource: e.target.value }))} />
              </Field>
              <Field label="Existing contacts" htmlFor="opt-dupe" hint="Matched by normalized phone number">
                <Select id="opt-dupe" value={opts.duplicateStrategy} onChange={(e) => setOpts((o) => ({ ...o, duplicateStrategy: e.target.value }))}>
                  <option value="skip">Skip duplicates</option>
                  <option value="update">Update existing contacts</option>
                </Select>
              </Field>
              <Field label="Add tags to every row" htmlFor="opt-tags" hint="Comma separated" className="lg:col-span-2">
                <Input id="opt-tags" value={opts.tags} placeholder="october-import, website-lead" onChange={(e) => setOpts((o) => ({ ...o, tags: e.target.value }))} />
              </Field>
            </div>
          </Card>
          <Card padded={false}>
            <div className="px-5 pt-4 text-sm font-semibold text-ink-800">File preview (first 5 rows)</div>
            <DataTable dense rowKey={(r) => JSON.stringify(r)} rows={file.rows} columns={file.headers.slice(0, 8).map((h) => ({ key: h, header: <span className={usedCols.has(h) ? 'text-brand-700' : ''}>{h}</span>, cell: (r: Record<string, string>) => <span className="text-xs">{r[h]}</span> }))} />
          </Card>
          <div className="flex justify-between">
            <Button variant="outline" icon={ArrowLeft} onClick={() => setStep(0)}>
              Back
            </Button>
            <Button iconRight={ArrowRight} disabled={!mapping.phone} loading={validate.isPending} onClick={() => validate.mutate()}>
              Validate {formatNumber(file.count)} rows
            </Button>
          </div>
        </div>
      )}

      {step === 2 && preview && t && (
        <div className="space-y-5">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6">
            <TotalTile label="Valid rows" value={t.valid} icon={CheckCircle2} tone="bg-emerald-50 text-emerald-600" hint={`of ${formatNumber(t.rows)}`} />
            <TotalTile label="New contacts" value={t.created} icon={UserPlus} tone="bg-brand-50 text-brand-600" />
            <TotalTile label={opts.duplicateStrategy === 'update' ? 'Will update' : 'Duplicates'} value={opts.duplicateStrategy === 'update' ? t.updated : t.duplicates} icon={Copy} tone="bg-sky-50 text-sky-600" />
            <TotalTile label="Invalid" value={t.invalid} icon={XCircle} tone="bg-red-50 text-red-600" hint="Rejected" />
            <TotalTile label="On DNC list" value={t.suppressed} icon={Ban} tone="bg-ink-100 text-ink-600" hint="Never dialed" />
            <TotalTile label="Consent unknown" value={t.consentUnknown} icon={HelpCircle} tone="bg-amber-50 text-amber-600" hint="Skipped by consent gate" />
          </div>
          {t.consentUnknown > 0 && (
            <Callout tone="amber" icon={AlertTriangle} title={`${formatNumber(t.consentUnknown)} contacts have unknown consent`}>
              They will be imported, but outbound campaigns skip them while your workspace requires consent. Add a consent column or source if you hold evidence.
            </Callout>
          )}
          {preview.preview && preview.preview.length > 0 && (
            <Card padded={false}>
              <div className="px-5 pt-4 text-sm font-semibold text-ink-800">How rows will be saved</div>
              <DataTable
                dense
                rowKey={(r) => String(r.row)}
                rows={preview.preview}
                columns={[
                  { key: 'row', header: 'Row', cell: (r) => <span className="text-xs text-ink-400">#{r.row}</span> },
                  { key: 'n', header: 'Name', cell: (r) => `${r.firstName ?? ''} ${r.lastName ?? ''}`.trim() || '—' },
                  { key: 'p', header: 'Phone (E.164)', cell: (r) => <span className="font-mono text-xs">{r.phoneE164}</span> },
                  { key: 'e', header: 'Email', cell: (r) => r.email ?? '—' },
                  { key: 't', header: 'Tags', cell: (r) => <span className="text-xs">{(r.tags ?? []).join(', ') || '—'}</span> },
                  { key: 'c', header: 'Consent', cell: (r) => <Badge tone={r.consentStatus === 'granted' ? 'green' : r.consentStatus === 'unknown' ? 'amber' : 'red'}>{titleCase(r.consentStatus)}</Badge> },
                  { key: 's', header: 'Status', cell: (r) => (r.suppressed ? <Badge tone="red">DNC</Badge> : r.exists ? <Badge tone="blue">Exists</Badge> : <Badge tone="green">New</Badge>) },
                ]}
              />
            </Card>
          )}
          <IssuesCard issues={preview.issues} />
          <div className="flex justify-between">
            <Button variant="outline" icon={ArrowLeft} onClick={() => setStep(1)}>
              Adjust mapping
            </Button>
            <Button icon={Upload} disabled={t.created + t.updated === 0} loading={commit.isPending} onClick={() => commit.mutate()}>
              Import {formatNumber(t.created + (opts.duplicateStrategy === 'update' ? t.updated : 0))} contacts
            </Button>
          </div>
        </div>
      )}

      {step === 3 && result && (
        <Card className="text-center">
          <span className="mx-auto mb-4 inline-flex h-16 w-16 items-center justify-center rounded-full bg-emerald-50 text-emerald-600 ring-8 ring-emerald-50/60">
            <CheckCircle2 size={32} />
          </span>
          <h2 className="text-xl font-bold text-ink-950">Import complete</h2>
          <p className="mt-1 text-sm text-ink-500">
            {formatNumber(result.totals.created)} created · {formatNumber(result.totals.updated)} updated · {formatNumber(result.totals.invalid)} rejected · {formatNumber(result.totals.suppressed)} on DNC list
          </p>
          <div className="mt-6 flex flex-wrap justify-center gap-2">
            <Button onClick={() => nav('/app/contacts')}>View contacts</Button>
            <Button variant="outline" onClick={() => nav('/app/campaigns/new')}>
              Create a campaign
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                setFile(null);
                setStep(0);
              }}
            >
              Import another file
            </Button>
          </div>
          {result.issues.length > 0 && (
            <div className="mt-6 text-left">
              <IssuesCard issues={result.issues} />
            </div>
          )}
        </Card>
      )}

      <Card padded={false} className="mt-8">
        <div className="px-5 pt-4">
          <div className="font-semibold text-ink-900">Recent imports</div>
          <p className="text-sm text-ink-500">Every import keeps a report for auditing.</p>
        </div>
        {recent.isLoading ? (
          <div className="flex justify-center py-8">
            <Spinner />
          </div>
        ) : (
          <DataTable
            dense
            rowKey={(r) => r.id}
            rows={recent.data?.items ?? []}
            empty={<EmptyState icon={FileSpreadsheet} title="No imports yet" />}
            columns={[
              { key: 'f', header: 'File', cell: (r) => <span className="font-medium text-ink-900">{r.fileName}</span> },
              { key: 'd', header: 'Date', cell: (r) => <span className="text-xs">{fmtDateTime(r.createdAt)}</span> },
              { key: 'r', header: 'Rows', align: 'right', cell: (r) => formatNumber(r.totals?.rows ?? 0) },
              { key: 'c', header: 'Created', align: 'right', cell: (r) => <span className="font-semibold text-emerald-700">{formatNumber(r.totals?.created ?? 0)}</span> },
              { key: 'u', header: 'Updated', align: 'right', cell: (r) => formatNumber(r.totals?.updated ?? 0) },
              { key: 'i', header: 'Invalid', align: 'right', cell: (r) => <span className={r.totals?.invalid ? 'text-red-600' : ''}>{formatNumber(r.totals?.invalid ?? 0)}</span> },
              { key: 'k', header: 'Consent unknown', align: 'right', cell: (r) => formatNumber(r.totals?.consentUnknown ?? 0) },
            ]}
          />
        )}
      </Card>
      <p className="mt-4 text-center text-xs text-ink-400">
        <Link to="/app/contacts" className="hover:text-brand-700">
          ← Back to contacts
        </Link>
      </p>
    </div>
  );
}

function IssuesCard({ issues }: { issues: { row: number; reason: string; value?: string }[] }) {
  if (!issues.length)
    return (
      <Callout tone="green" icon={CheckCircle2} title="No issues found">
        Every row passed validation.
      </Callout>
    );
  return (
    <Card padded={false}>
      <div className="flex items-center justify-between px-5 pt-4">
        <div className="text-sm font-semibold text-ink-800">Issues ({issues.length}{issues.length >= 200 ? '+' : ''})</div>
      </div>
      <div className="vp-scroll max-h-80 overflow-y-auto">
        <DataTable
          dense
          rowKey={(r) => `${r.row}-${r.reason}`}
          rows={issues}
          columns={[
            { key: 'row', header: 'Row', cell: (r) => <span className="text-xs text-ink-400">#{r.row}</span> },
            { key: 'reason', header: 'Reason', cell: (r) => <span className={r.reason.includes('do-not-call') ? 'text-ink-700' : r.reason.startsWith('Duplicate') || r.reason.startsWith('Already') ? 'text-sky-700' : 'text-red-600'}>{r.reason}</span> },
            { key: 'value', header: 'Value', cell: (r) => <span className="font-mono text-xs">{r.value ?? '—'}</span> },
          ]}
        />
      </div>
    </Card>
  );
}
