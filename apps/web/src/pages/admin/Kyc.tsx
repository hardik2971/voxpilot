import { useEffect, useState, type KeyboardEvent } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, BadgeCheck, Building2, Clock, Globe2, Landmark, Plus, RefreshCw, Save, ShieldCheck, X, XCircle } from 'lucide-react';
import { toast } from 'sonner';
import { KYC_DEFAULT_REQUIRED_COUNTRIES, KYC_NUMBER_TYPES, type KycNumberType } from '@voxpilot/shared';
import { api, errorMessage, type Paged } from '../../lib/api';
import { fmtDate, fmtDateTime, fmtRelative, formatNumber, titleCase } from '../../lib/format';
import { Badge, Button, Callout, Card, CardHeader, DataTable, Drawer, EmptyState, ErrorState, Field, IconButton, Input, PageHeader, Pagination, SearchInput, Select, Skeleton, StatRow, StatusBadge, Tabs, Textarea, useConfirm } from '../../components/ui';
import { BundleStatusBadge, DocumentList, KycDetails, KycStatusBadge, countryName, xhrJson, type KycSubmission } from '../app/Verification';
import { Code, ReadOnlyNote, TableCard, useIsSuper } from './admin-shared';

type QueueStatus = 'draft' | 'submitted' | 'in_review' | 'approved' | 'rejected';

interface QueueRow {
  id: string;
  tenantId: string;
  tenantName: string;
  tenantSlug: string;
  status: QueueStatus;
  businessName: string | null;
  country: string | null;
  documentsCount: number;
  submittedAt: string | null;
  reviewedAt: string | null;
  updatedAt: string;
}
interface QueueResponse extends Paged<QueueRow> {
  counts: Record<QueueStatus, number>;
}
interface KycDetail {
  submission: KycSubmission;
  tenant: { id: string; name: string; slug: string; country: string; kycStatus: string; status: string };
  reviewer: { id: string; name: string; email: string } | null;
  twilioConfigured: boolean;
}

const QUEUE_TABS: { id: QueueStatus | 'all'; label: string }[] = [
  { id: 'submitted', label: 'Submitted' },
  { id: 'in_review', label: 'In review' },
  { id: 'rejected', label: 'Changes requested' },
  { id: 'approved', label: 'Verified' },
  { id: 'draft', label: 'Drafts' },
  { id: 'all', label: 'All' },
];

const COUNTRY_RE = /^[A-Za-z]{2}$/;
function validCountry(code: string) {
  if (!COUNTRY_RE.test(code)) return false;
  const name = countryName(code);
  // Intl returns the code itself for unknown regions.
  return name.toUpperCase() !== code.toUpperCase();
}

// ------------------------------------------------------------------ Required countries settings
function RequiredCountriesCard({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient();
  const settings = useQuery({ queryKey: ['admin-kyc-settings'], queryFn: () => api.get<{ requiredCountries: string[] }>('/admin/kyc/settings') });
  const [list, setList] = useState<string[] | null>(null);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (settings.data && list === null) setList(settings.data.requiredCountries);
  }, [settings.data, list]);
  const current = list ?? settings.data?.requiredCountries ?? [];
  const dirty = !!settings.data && JSON.stringify([...current].sort()) !== JSON.stringify([...settings.data.requiredCountries].sort());

  const save = useMutation({
    mutationFn: () => xhrJson<{ requiredCountries: string[] }>('PUT', '/admin/kyc/settings', { requiredCountries: current }),
    onSuccess: (r) => {
      qc.setQueryData(['admin-kyc-settings'], r);
      setList(r.requiredCountries);
      toast.success('Required countries updated');
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const add = () => {
    const codes = draft
      .split(/[\s,]+/)
      .map((c) => c.trim().toUpperCase())
      .filter(Boolean);
    if (!codes.length) return;
    const bad = codes.find((c) => !validCountry(c));
    if (bad) return setError(`“${bad}” is not a valid ISO 3166-1 alpha-2 country code.`);
    const next = [...current];
    for (const c of codes) if (!next.includes(c)) next.push(c);
    setList(next);
    setDraft('');
    setError(null);
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      add();
    }
  };

  return (
    <Card>
      <CardHeader
        icon={Globe2}
        title="Required countries"
        description="Tenants must have an approved verification before buying numbers in these countries. US and CA never require it."
        actions={
          canEdit && (
            <>
              <Button size="sm" variant="ghost" onClick={() => setList([...KYC_DEFAULT_REQUIRED_COUNTRIES])}>
                Reset to defaults
              </Button>
              <Button size="sm" icon={Save} disabled={!dirty} loading={save.isPending} onClick={() => save.mutate()}>
                Save
              </Button>
            </>
          )
        }
      />
      {settings.isLoading ? (
        <Skeleton className="h-16" />
      ) : settings.error ? (
        <ErrorState error={settings.error} onRetry={() => settings.refetch()} className="!py-6" />
      ) : (
        <>
          {current.length ? (
            <ul className="flex flex-wrap gap-1.5" aria-label="Required countries">
              {[...current].sort().map((c) => (
                <li key={c} className="inline-flex items-center gap-1 rounded-lg border border-ink-200 bg-white py-0.5 pl-2 pr-0.5 text-xs font-medium text-ink-700" title={countryName(c)}>
                  <span className="font-mono">{c}</span>
                  <span className="text-ink-500">{countryName(c)}</span>
                  {canEdit ? (
                    <button type="button" aria-label={`Remove ${countryName(c)}`} onClick={() => setList(current.filter((x) => x !== c))} className="rounded-md p-0.5 text-ink-400 hover:bg-ink-100 hover:text-ink-800">
                      <X size={13} />
                    </button>
                  ) : (
                    <span className="w-1" />
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-ink-500">No countries require verification — every tenant can buy numbers anywhere supported.</p>
          )}
          {canEdit && (
            <Field className="mt-4 max-w-md" htmlFor="kyc-country-add" error={error} hint="Two-letter ISO codes, e.g. DE or GB. Separate several with commas.">
              <div className="flex gap-2">
                <Input id="kyc-country-add" aria-label="Add country code" value={draft} maxLength={60} invalid={!!error} onChange={(e) => { setDraft(e.target.value); setError(null); }} onKeyDown={onKey} placeholder="Add country code…" className="uppercase" />
                <Button type="button" variant="outline" icon={Plus} onClick={add} disabled={!draft.trim()}>
                  Add
                </Button>
              </div>
            </Field>
          )}
        </>
      )}
    </Card>
  );
}

// ------------------------------------------------------------------ Detail drawer
function KycDrawer({ id, onClose, canEdit }: { id: string | null; onClose: () => void; canEdit: boolean }) {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const [notes, setNotes] = useState('');
  const [bundleCountry, setBundleCountry] = useState('');
  const [numberType, setNumberType] = useState<KycNumberType>('local');
  const [refreshing, setRefreshing] = useState<string | null>(null);
  const detail = useQuery({ queryKey: ['admin-kyc', id], queryFn: () => api.get<KycDetail>(`/admin/kyc/${id}`), enabled: !!id });
  const d = detail.data;
  const s = d?.submission;

  useEffect(() => {
    setNotes('');
    setBundleCountry('');
    setNumberType('local');
  }, [id]);
  useEffect(() => {
    if (s && !bundleCountry) setBundleCountry((s.address?.country || d?.tenant.country || '').toUpperCase());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s?.id]);
  useEffect(() => {
    if (s?.reviewNotes && !notes) setNotes(s.reviewNotes);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s?.id]);

  const applied = (r: KycDetail) => {
    qc.setQueryData(['admin-kyc', id], r);
    qc.invalidateQueries({ queryKey: ['admin-kyc-list'] });
  };

  const review = useMutation({
    mutationFn: (decision: 'approve' | 'reject' | 'in_review') => api.post<KycDetail>(`/admin/kyc/${id}/review`, { decision, notes: notes.trim() }),
    onSuccess: (r, decision) => {
      applied(r);
      toast.success(decision === 'approve' ? 'Verification approved' : decision === 'reject' ? 'Changes requested — the tenant has been notified' : 'Marked as in review');
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const decide = async (decision: 'approve' | 'reject' | 'in_review') => {
    if (decision === 'approve' && !(await confirm({ title: `Approve ${d?.tenant.name ?? 'this tenant'}?`, message: 'The tenant will be able to buy numbers in every country that requires verification.', confirmLabel: 'Approve' }))) return;
    review.mutate(decision);
  };

  const createBundle = useMutation({
    mutationFn: () => api.post<KycDetail>(`/admin/kyc/${id}/regulatory-bundles`, { country: bundleCountry.toUpperCase(), numberType }),
    onSuccess: (r) => {
      applied(r);
      toast.success(r.twilioConfigured ? 'Regulatory bundle created' : 'Sandbox bundle created');
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const refreshBundle = async (sid: string) => {
    setRefreshing(sid);
    try {
      applied(await api.post<KycDetail>(`/admin/kyc/${id}/regulatory-bundles/${encodeURIComponent(sid)}/refresh`));
      toast.success('Bundle status refreshed');
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setRefreshing(null);
    }
  };

  const rejectNotesOk = notes.trim().length >= 5;
  const reviewable = s && ['submitted', 'in_review', 'approved', 'rejected'].includes(s.status);

  return (
    <Drawer
      open={!!id}
      onClose={onClose}
      width="max-w-2xl"
      title={d ? d.tenant.name : 'Verification'}
      description={
        d && (
          <span className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-xs">{d.tenant.slug}</span>
            <KycStatusBadge status={d.submission.status} />
          </span>
        )
      }
    >
      {detail.isLoading ? (
        <div className="space-y-3">
          <Skeleton className="h-24" />
          <Skeleton className="h-48" />
          <Skeleton className="h-32" />
        </div>
      ) : detail.error || !d || !s ? (
        <ErrorState error={detail.error} onRetry={() => detail.refetch()} />
      ) : (
        <div className="space-y-6">
          <div className="rounded-xl border border-ink-200 px-4">
            <StatRow label="Tenant status" value={<StatusBadge status={d.tenant.status} />} />
            <StatRow label="Tenant verification" value={<KycStatusBadge status={d.tenant.kycStatus} />} />
            <StatRow label="Workspace country" value={countryName(d.tenant.country)} />
            <StatRow label="Submitted" value={fmtDateTime(s.submittedAt)} />
            <StatRow label="Last updated" value={fmtRelative(s.updatedAt)} />
            {s.reviewedAt && <StatRow label="Reviewed" value={`${fmtDateTime(s.reviewedAt)}${d.reviewer ? ` by ${d.reviewer.name}` : ''}`} />}
          </div>

          <KycDetails s={s} />

          <section>
            <h3 className="mb-2 text-sm font-semibold text-ink-900">Documents ({s.documents.length})</h3>
            <DocumentList docs={s.documents} onExpired={async () => (await detail.refetch()).data?.submission.documents} />
          </section>

          <section className="rounded-xl border border-ink-200 p-4">
            <h3 className="mb-1 text-sm font-semibold text-ink-900">Review decision</h3>
            {s.status === 'draft' ? (
              <p className="text-sm text-ink-500">The tenant is still editing this submission. You can review it once it has been submitted.</p>
            ) : canEdit && reviewable ? (
              <>
                <Field label="Notes to tenant" htmlFor="kyc-review-notes" hint="Required when requesting changes (at least 5 characters). Shown to the tenant." className="mt-2">
                  <Textarea id="kyc-review-notes" rows={4} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. The proof of address must be dated within the last 3 months." maxLength={2000} />
                </Field>
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button variant="success" icon={BadgeCheck} loading={review.isPending && review.variables === 'approve'} disabled={review.isPending || s.status === 'approved'} onClick={() => decide('approve')}>
                    Approve
                  </Button>
                  <Button variant="danger" icon={XCircle} loading={review.isPending && review.variables === 'reject'} disabled={review.isPending || !rejectNotesOk} onClick={() => decide('reject')} title={rejectNotesOk ? undefined : 'Add notes explaining what needs to change'}>
                    Request changes
                  </Button>
                  <Button variant="outline" icon={Clock} loading={review.isPending && review.variables === 'in_review'} disabled={review.isPending || s.status === 'in_review'} onClick={() => decide('in_review')}>
                    Mark in review
                  </Button>
                </div>
              </>
            ) : (
              <p className="whitespace-pre-line text-sm text-ink-600">{s.reviewNotes || 'No review notes.'}</p>
            )}
          </section>

          <section className="rounded-xl border border-ink-200 p-4">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <h3 className="flex items-center gap-2 text-sm font-semibold text-ink-900">
                <Landmark size={15} className="text-ink-400" aria-hidden /> Regulatory bundles
              </h3>
              {!d.twilioConfigured && <Badge tone="amber">Sandbox mode</Badge>}
            </div>
            {!d.twilioConfigured && (
              <div className="mb-3">
                <Callout tone="amber" icon={AlertTriangle}>
                  Twilio is not configured, so bundles are simulated (Sandbox) and are not submitted to a carrier.
                </Callout>
              </div>
            )}
            {s.regulatoryBundles.length ? (
              <ul className="mb-3 divide-y divide-ink-100 rounded-xl border border-ink-200">
                {s.regulatoryBundles.map((b) => (
                  <li key={b.sid} className="flex flex-wrap items-center gap-3 px-3 py-2.5">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5 text-sm font-medium text-ink-900">
                        {countryName(b.country)} <span className="text-ink-500">· {titleCase(b.numberType)}</span>
                        {b.sandbox && <Badge tone="gray">Sandbox</Badge>}
                      </div>
                      <div className="break-all font-mono text-[11px] text-ink-400">
                        {b.sid} · updated {fmtRelative(b.updatedAt)}
                      </div>
                    </div>
                    <BundleStatusBadge status={b.status} />
                    {canEdit && <IconButton icon={RefreshCw} label={`Refresh ${b.sid}`} size="sm" disabled={refreshing === b.sid} className={refreshing === b.sid ? 'animate-spin' : undefined} onClick={() => refreshBundle(b.sid)} />}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mb-3 text-sm text-ink-500">No bundles yet.</p>
            )}
            {canEdit && (
              <div className="grid gap-2 sm:grid-cols-[120px_minmax(0,1fr)_auto] sm:items-end">
                <Field label="Country" htmlFor="kyc-bundle-country">
                  <Input id="kyc-bundle-country" value={bundleCountry} maxLength={2} onChange={(e) => setBundleCountry(e.target.value.toUpperCase())} placeholder="DE" className="uppercase" invalid={!!bundleCountry && !validCountry(bundleCountry)} />
                </Field>
                <Field label="Number type" htmlFor="kyc-bundle-type">
                  <Select id="kyc-bundle-type" value={numberType} onChange={(e) => setNumberType(e.target.value as KycNumberType)}>
                    {KYC_NUMBER_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {titleCase(t)}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Button icon={Plus} loading={createBundle.isPending} disabled={!validCountry(bundleCountry)} onClick={() => createBundle.mutate()}>
                  Create bundle
                </Button>
              </div>
            )}
            {canEdit && s.status !== 'approved' && <p className="mt-2 text-xs text-ink-500">Bundles are normally created after the submission is approved.</p>}
          </section>
        </div>
      )}
    </Drawer>
  );
}

// ------------------------------------------------------------------ Page
export default function AdminKyc() {
  const isSuper = useIsSuper();
  const [tab, setTab] = useState<QueueStatus | 'all'>('submitted');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [openId, setOpenId] = useState<string | null>(null);
  const list = useQuery({
    queryKey: ['admin-kyc-list', tab, q, page],
    queryFn: () => api.get<QueueResponse>('/admin/kyc', { status: tab === 'all' ? '' : tab, q, page, pageSize: 25 }),
    placeholderData: keepPreviousData,
  });
  const counts = list.data?.counts;
  const total = counts ? Object.values(counts).reduce((a, b) => a + (b ?? 0), 0) : undefined;

  return (
    <div>
      <PageHeader
        title="Business verification"
        description="Review tenant KYC submissions, request changes, and create carrier regulatory bundles."
        badge={counts && counts.submitted > 0 ? <Badge tone="blue" dot pulse>{formatNumber(counts.submitted)} awaiting review</Badge> : undefined}
        actions={!isSuper && <ReadOnlyNote />}
      />
      <div className="space-y-6">
        <TableCard
          toolbar={
            <div className="flex w-full min-w-0 flex-col gap-3">
              <Tabs tabs={QUEUE_TABS.map((t) => ({ id: t.id, label: t.label, count: t.id === 'all' ? total : counts?.[t.id] }))} value={tab} onChange={(v) => { setTab(v as QueueStatus | 'all'); setPage(1); }} />
              <div className="flex flex-wrap items-center gap-2">
                <SearchInput value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder="Search tenant or business…" className="w-full sm:w-80" />
                {list.data && <span className="ml-auto text-sm text-ink-500">{formatNumber(list.data.total)} submissions</span>}
              </div>
            </div>
          }
          footer={list.data && <Pagination page={list.data.page} pageCount={list.data.pageCount} total={list.data.total} pageSize={list.data.pageSize} onPage={setPage} />}
        >
          {list.error ? (
            <ErrorState error={list.error} onRetry={() => list.refetch()} />
          ) : (
            <DataTable
              rows={list.data?.items}
              loading={list.isLoading}
              rowKey={(r) => r.id}
              onRowClick={(r) => setOpenId(r.id)}
              empty={<EmptyState icon={ShieldCheck} title={tab === 'submitted' ? 'Queue is clear' : 'No submissions'} description={q ? 'Try a different search.' : tab === 'submitted' ? 'There are no submissions waiting for review.' : 'Nothing matches this filter.'} />}
              columns={[
                {
                  key: 'tenant',
                  header: 'Tenant',
                  cell: (r) => (
                    <div className="min-w-0">
                      <div className="truncate font-semibold text-ink-900">{r.tenantName}</div>
                      <div className="truncate text-xs text-ink-500">{r.tenantSlug}</div>
                    </div>
                  ),
                },
                {
                  key: 'business',
                  header: 'Business',
                  cell: (r) => (
                    <div className="min-w-0">
                      <div className="truncate text-ink-800">{r.businessName || <span className="text-ink-400">Not provided</span>}</div>
                      <div className="text-xs text-ink-500">{r.documentsCount} document{r.documentsCount === 1 ? '' : 's'}</div>
                    </div>
                  ),
                },
                { key: 'country', header: 'Country', cell: (r) => (r.country ? <span title={countryName(r.country)}><Code>{r.country}</Code> <span className="text-xs text-ink-500">{countryName(r.country)}</span></span> : <span className="text-ink-400">—</span>) },
                { key: 'status', header: 'Status', cell: (r) => <KycStatusBadge status={r.status} /> },
                { key: 'submitted', header: 'Submitted', cell: (r) => (r.submittedAt ? <span title={fmtDateTime(r.submittedAt)}>{fmtRelative(r.submittedAt)}</span> : <span className="text-ink-400">—</span>) },
                { key: 'reviewed', header: 'Reviewed', cell: (r) => (r.reviewedAt ? fmtDate(r.reviewedAt) : <span className="text-ink-400">—</span>) },
              ]}
            />
          )}
        </TableCard>

        <RequiredCountriesCard canEdit={isSuper} />

        <Card>
          <div className="flex items-start gap-3 text-sm text-ink-600">
            <Building2 size={16} className="mt-0.5 shrink-0 text-ink-400" aria-hidden />
            <p>
              Approving a submission marks the tenant as verified immediately. Tenants can later reopen an approved submission to update their details; their approval stays valid until they re-submit.
            </p>
          </div>
        </Card>
      </div>
      <KycDrawer id={openId} onClose={() => setOpenId(null)} canEdit={isSuper} />
    </div>
  );
}
