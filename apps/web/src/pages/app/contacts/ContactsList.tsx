import { useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Archive, ArchiveRestore, Ban, Download, Flame, Plus, ShieldCheck, ShieldOff, Tag, Trash2, Upload, Users, X } from 'lucide-react';
import { CONSENT_STATUSES, LEAD_STAGES, LEAD_STAGE_LABELS, LEAD_TEMPERATURES } from '@voxpilot/shared';
import { api, errorMessage, type Paged } from '../../../lib/api';
import { useAuth } from '../../../lib/auth';
import { fmtDate, fmtRelative, fullName, titleCase } from '../../../lib/format';
import { Avatar, Badge, Button, Card, Checkbox, DataTable, EmptyState, ErrorState, Field, Input, Modal, PageHeader, Pagination, SearchInput, Select, StatusBadge, Tabs, useConfirm, type Column } from '../../../components/ui';
import { ContactFormModal, type ContactRecord } from './ContactForm';

const stageTone: Record<string, 'gray' | 'blue' | 'brand' | 'green' | 'amber' | 'red'> = { new: 'gray', contacted: 'blue', qualified: 'brand', appointment: 'amber', converted: 'green', lost: 'red' };

export function StageBadge({ stage }: { stage: string }) {
  return (
    <Badge tone={stageTone[stage] ?? 'gray'}>{LEAD_STAGE_LABELS[stage as keyof typeof LEAD_STAGE_LABELS] ?? titleCase(stage)}</Badge>
  );
}

export function ScoreChip({ score, temperature }: { score: number | null; temperature: string | null }) {
  if (score === null && !temperature) return <span className="text-ink-400">—</span>;
  const color = temperature === 'hot' ? 'text-red-600 bg-red-50 ring-red-200' : temperature === 'warm' ? 'text-amber-700 bg-amber-50 ring-amber-200' : 'text-sky-700 bg-sky-50 ring-sky-200';
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ring-inset ${color}`}>
      {temperature === 'hot' && <Flame size={12} />}
      {score ?? '—'}
      <span className="font-medium capitalize opacity-75">{temperature}</span>
    </span>
  );
}

function ContactsTab() {
  const nav = useNavigate();
  const qc = useQueryClient();
  const { can } = useAuth();
  const confirm = useConfirm();
  const [sp, setSp] = useSearchParams();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [adding, setAdding] = useState(false);
  const [bulk, setBulk] = useState<null | 'tag' | 'stage' | 'consent'>(null);
  const [bulkValue, setBulkValue] = useState('');
  const filters = {
    q: sp.get('q') ?? '',
    tag: sp.get('tag') ?? '',
    stage: sp.get('stage') ?? '',
    consent: sp.get('consent') ?? '',
    temperature: sp.get('temperature') ?? '',
    archived: sp.get('archived') ?? '',
    sort: sp.get('sort') ?? 'created',
    page: Number(sp.get('page') ?? 1),
  };
  const setFilter = (k: string, v: string) => {
    const n = new URLSearchParams(sp);
    if (v) n.set(k, v);
    else n.delete(k);
    if (k !== 'page') n.delete('page');
    setSp(n, { replace: true });
    setSelected(new Set());
  };
  const query = { ...filters, pageSize: 25 };
  const list = useQuery({ queryKey: ['contacts', query], queryFn: () => api.get<Paged<ContactRecord>>('/contacts', query), placeholderData: keepPreviousData });
  const tags = useQuery({ queryKey: ['contact-tags'], queryFn: () => api.get<{ items: { tag: string; n: number }[] }>('/contacts/tags') });

  const bulkMut = useMutation({
    mutationFn: (b: { action: string; value?: string }) => api.post('/contacts/bulk', { ids: [...selected], ...b }),
    onSuccess: (r: any) => {
      toast.success(`Updated ${r.count} contacts`);
      setSelected(new Set());
      setBulk(null);
      setBulkValue('');
      qc.invalidateQueries({ queryKey: ['contacts'] });
      qc.invalidateQueries({ queryKey: ['contact-tags'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const rows = list.data?.items ?? [];
  const allSelected = rows.length > 0 && rows.every((r) => selected.has(r.id));
  const manage = can('contacts.manage');
  const hasFilters = !!(filters.q || filters.tag || filters.stage || filters.consent || filters.temperature || filters.archived);

  const columns = useMemo<Column<ContactRecord>[]>(
    () => [
      ...(manage
        ? [
            {
              key: 'sel',
              header: (
                <Checkbox
                  checked={allSelected}
                  indeterminate={!allSelected && rows.some((r) => selected.has(r.id))}
                  onChange={(v) => setSelected(v ? new Set(rows.map((r) => r.id)) : new Set())}
                />
              ),
              className: 'w-10',
              cell: (r: ContactRecord) => (
                <span onClick={(e) => e.stopPropagation()}>
                  <Checkbox
                    checked={selected.has(r.id)}
                    onChange={(v) =>
                      setSelected((s) => {
                        const n = new Set(s);
                        if (v) n.add(r.id);
                        else n.delete(r.id);
                        return n;
                      })
                    }
                  />
                </span>
              ),
            } as Column<ContactRecord>,
          ]
        : []),
      {
        key: 'name',
        header: 'Contact',
        cell: (r) => (
          <div className="flex items-center gap-3">
            <Avatar name={fullName(r)} size={34} />
            <div className="min-w-0">
              <div className="truncate font-medium text-ink-900">{fullName(r)}</div>
              <div className="truncate text-xs text-ink-500">{r.company ?? r.email ?? '—'}</div>
            </div>
          </div>
        ),
      },
      {
        key: 'phone',
        header: 'Phone',
        cell: (r) => (
          <div className="flex items-center gap-1.5 font-mono text-[13px] text-ink-700">
            {r.phoneE164}
            {r.suppressed && (
              <span title="On do-not-call list" className="text-red-500">
                <Ban size={13} />
              </span>
            )}
          </div>
        ),
      },
      {
        key: 'tags',
        header: 'Tags',
        cell: (r) => (
          <div className="flex max-w-[220px] flex-wrap gap-1">
            {r.tags.slice(0, 3).map((t) => (
              <Badge key={t} tone="brand">
                {t}
              </Badge>
            ))}
            {r.tags.length > 3 && <Badge>+{r.tags.length - 3}</Badge>}
            {!r.tags.length && <span className="text-ink-400">—</span>}
          </div>
        ),
      },
      { key: 'stage', header: 'Stage', cell: (r) => <StageBadge stage={r.leadStage} /> },
      { key: 'score', header: 'Score', cell: (r) => <ScoreChip score={r.leadScore} temperature={r.leadTemperature} /> },
      { key: 'consent', header: 'Consent', cell: (r) => <StatusBadge status={r.consentStatus} /> },
      { key: 'last', header: 'Last called', cell: (r) => <span className="text-xs text-ink-500">{r.lastCalledAt ? fmtRelative(r.lastCalledAt) : 'Never'}</span> },
    ],
    [manage, rows, selected, allSelected],
  );

  return (
    <>
      <Card padded={false}>
        <div className="flex flex-col gap-3 border-b border-ink-100 p-4 lg:flex-row lg:items-center">
          <SearchInput className="lg:w-72" value={filters.q} onChange={(v) => setFilter('q', v)} placeholder="Search name, phone, email, company" />
          <div className="flex flex-wrap gap-2">
            <Select className="!h-9 !w-auto" aria-label="Tag" value={filters.tag} onChange={(e) => setFilter('tag', e.target.value)}>
              <option value="">All tags</option>
              {tags.data?.items.map((t) => (
                <option key={t.tag} value={t.tag}>
                  {t.tag} ({t.n})
                </option>
              ))}
            </Select>
            <Select className="!h-9 !w-auto" aria-label="Stage" value={filters.stage} onChange={(e) => setFilter('stage', e.target.value)}>
              <option value="">All stages</option>
              {LEAD_STAGES.map((s) => (
                <option key={s} value={s}>
                  {LEAD_STAGE_LABELS[s]}
                </option>
              ))}
            </Select>
            <Select className="!h-9 !w-auto" aria-label="Consent" value={filters.consent} onChange={(e) => setFilter('consent', e.target.value)}>
              <option value="">Any consent</option>
              {CONSENT_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {titleCase(s)}
                </option>
              ))}
            </Select>
            <Select className="!h-9 !w-auto" aria-label="Temperature" value={filters.temperature} onChange={(e) => setFilter('temperature', e.target.value)}>
              <option value="">Any temperature</option>
              {LEAD_TEMPERATURES.map((s) => (
                <option key={s} value={s}>
                  {titleCase(s)}
                </option>
              ))}
            </Select>
            <Select className="!h-9 !w-auto" aria-label="Sort" value={filters.sort} onChange={(e) => setFilter('sort', e.target.value)}>
              <option value="created">Newest</option>
              <option value="name">Name</option>
              <option value="score">Lead score</option>
              <option value="lastCalled">Last called</option>
            </Select>
            <Select className="!h-9 !w-auto" aria-label="Archived" value={filters.archived} onChange={(e) => setFilter('archived', e.target.value)}>
              <option value="">Active</option>
              <option value="true">Archived</option>
            </Select>
            {hasFilters && (
              <Button size="sm" variant="ghost" icon={X} onClick={() => setSp(new URLSearchParams(), { replace: true })}>
                Clear
              </Button>
            )}
          </div>
        </div>
        {selected.size > 0 && (
          <div className="flex flex-wrap items-center gap-2 border-b border-brand-100 bg-brand-50/70 px-4 py-2.5 text-sm">
            <span className="font-semibold text-brand-800">{selected.size} selected</span>
            <span className="mx-1 h-4 w-px bg-brand-200" />
            <Button size="xs" variant="outline" icon={Tag} onClick={() => setBulk('tag')}>
              Add tag
            </Button>
            <Button size="xs" variant="outline" onClick={() => setBulk('stage')}>
              Set stage
            </Button>
            <Button size="xs" variant="outline" icon={ShieldCheck} onClick={() => setBulk('consent')}>
              Set consent
            </Button>
            {filters.archived ? (
              <Button size="xs" variant="outline" icon={ArchiveRestore} loading={bulkMut.isPending} onClick={() => bulkMut.mutate({ action: 'unarchive' })}>
                Restore
              </Button>
            ) : (
              <Button
                size="xs"
                variant="outline"
                icon={Archive}
                onClick={async () => {
                  if (await confirm({ title: `Archive ${selected.size} contacts?`, message: 'Archived contacts are hidden and never dialed. Call history is kept.', confirmLabel: 'Archive' })) bulkMut.mutate({ action: 'archive' });
                }}
              >
                Archive
              </Button>
            )}
            <button className="ml-auto text-xs font-medium text-ink-500 hover:text-ink-800" onClick={() => setSelected(new Set())}>
              Clear selection
            </button>
          </div>
        )}
        {list.isError ? (
          <ErrorState error={list.error} onRetry={() => list.refetch()} />
        ) : (
          <DataTable
            columns={columns}
            rows={rows}
            loading={list.isLoading}
            rowKey={(r) => r.id}
            onRowClick={(r) => nav(`/app/contacts/${r.id}`)}
            empty={
              <EmptyState
                icon={Users}
                title={hasFilters ? 'No contacts match these filters' : 'No contacts yet'}
                description={hasFilters ? 'Try clearing filters or searching for something else.' : 'Import a CSV or add contacts one by one. Consent and do-not-call checks run automatically.'}
                action={
                  !hasFilters && manage ? (
                    <div className="flex gap-2">
                      <Button icon={Upload} onClick={() => nav('/app/contacts/import')}>
                        Import CSV
                      </Button>
                      <Button variant="outline" icon={Plus} onClick={() => setAdding(true)}>
                        Add contact
                      </Button>
                    </div>
                  ) : undefined
                }
              />
            }
          />
        )}
        {list.data && <Pagination page={list.data.page} pageCount={list.data.pageCount} total={list.data.total} pageSize={list.data.pageSize} onPage={(p) => setFilter('page', String(p))} />}
      </Card>

      <ContactFormModal open={adding} onClose={() => setAdding(false)} onSaved={(c) => nav(`/app/contacts/${c.id}`)} />

      <Modal
        open={!!bulk}
        onClose={() => setBulk(null)}
        size="sm"
        title={bulk === 'tag' ? 'Add tag' : bulk === 'stage' ? 'Set lead stage' : 'Set consent status'}
        description={`Applies to ${selected.size} selected contacts.`}
        footer={
          <>
            <Button variant="outline" onClick={() => setBulk(null)}>
              Cancel
            </Button>
            <Button disabled={!bulkValue} loading={bulkMut.isPending} onClick={() => bulkMut.mutate({ action: bulk!, value: bulkValue })}>
              Apply
            </Button>
          </>
        }
      >
        {bulk === 'tag' && (
          <Field label="Tag" htmlFor="bulk-tag">
            <Input id="bulk-tag" value={bulkValue} onChange={(e) => setBulkValue(e.target.value)} placeholder="e.g. q4-priority" autoFocus />
          </Field>
        )}
        {bulk === 'stage' && (
          <Select aria-label="Stage" value={bulkValue} onChange={(e) => setBulkValue(e.target.value)}>
            <option value="">Choose a stage…</option>
            {LEAD_STAGES.map((s) => (
              <option key={s} value={s}>
                {LEAD_STAGE_LABELS[s]}
              </option>
            ))}
          </Select>
        )}
        {bulk === 'consent' && (
          <div className="space-y-3">
            <Select aria-label="Consent" value={bulkValue} onChange={(e) => setBulkValue(e.target.value)}>
              <option value="">Choose a status…</option>
              {CONSENT_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {titleCase(s)}
                </option>
              ))}
            </Select>
            <p className="text-xs text-ink-500">Only mark consent as granted when you hold evidence for every selected contact. Changes are audited.</p>
          </div>
        )}
      </Modal>
    </>
  );
}

function SuppressionTab() {
  const qc = useQueryClient();
  const { can } = useAuth();
  const confirm = useConfirm();
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState(false);
  const [phone, setPhone] = useState('');
  const [reason, setReason] = useState('Requested do-not-call');
  const list = useQuery({ queryKey: ['suppression', q, page], queryFn: () => api.get<Paged<any>>('/suppression', { q, page, pageSize: 25 }), placeholderData: keepPreviousData });
  const add = useMutation({
    mutationFn: () => api.post('/suppression', { phone, reason }),
    onSuccess: () => {
      toast.success('Number added to the do-not-call list');
      setOpen(false);
      setPhone('');
      qc.invalidateQueries({ queryKey: ['suppression'] });
      qc.invalidateQueries({ queryKey: ['contacts'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.delete(`/suppression/${id}`),
    onSuccess: () => {
      toast.success('Removed from do-not-call list');
      qc.invalidateQueries({ queryKey: ['suppression'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const sourceTone: Record<string, 'gray' | 'red' | 'brand' | 'amber'> = { manual: 'gray', call_outcome: 'red', workflow: 'brand', import: 'amber', api: 'amber' };
  return (
    <Card padded={false}>
      <div className="flex flex-col gap-3 border-b border-ink-100 p-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="font-semibold text-ink-900">Do-not-call list</div>
          <p className="text-sm text-ink-500">Numbers here are never dialed by any campaign, even if they are re-imported.</p>
        </div>
        <div className="flex gap-2">
          <SearchInput className="sm:w-56" value={q} onChange={(v) => (setQ(v), setPage(1))} placeholder="Search number" />
          {can('contacts.manage') && (
            <Button icon={Ban} onClick={() => setOpen(true)}>
              Add number
            </Button>
          )}
        </div>
      </div>
      {list.isError ? (
        <ErrorState error={list.error} onRetry={() => list.refetch()} />
      ) : (
        <DataTable
          rows={list.data?.items}
          loading={list.isLoading}
          rowKey={(r) => r.id}
          empty={<EmptyState icon={ShieldOff} title="No suppressed numbers" description="Numbers are added automatically when a caller asks not to be contacted." />}
          columns={[
            { key: 'p', header: 'Phone', cell: (r) => <span className="font-mono text-[13px] font-medium text-ink-900">{r.phoneE164}</span> },
            { key: 'r', header: 'Reason', cell: (r) => r.reason },
            { key: 's', header: 'Source', cell: (r) => <Badge tone={sourceTone[r.source] ?? 'gray'}>{titleCase(r.source)}</Badge> },
            { key: 'd', header: 'Added', cell: (r) => <span className="text-xs text-ink-500">{fmtDate(r.createdAt)}</span> },
            {
              key: 'a',
              header: '',
              align: 'right',
              cell: (r) =>
                can('contacts.manage') ? (
                  <Button
                    size="xs"
                    variant="ghost"
                    icon={Trash2}
                    onClick={async () => {
                      if (await confirm({ title: `Remove ${r.phoneE164}?`, message: 'This number becomes callable again if the contact has valid consent. Only remove it with documented permission.', tone: 'danger', confirmLabel: 'Remove' }))
                        remove.mutate(r.id);
                    }}
                  >
                    Remove
                  </Button>
                ) : null,
            },
          ]}
        />
      )}
      {list.data && <Pagination page={list.data.page} pageCount={list.data.pageCount} total={list.data.total} pageSize={list.data.pageSize} onPage={setPage} />}
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        size="sm"
        icon={Ban}
        title="Add to do-not-call list"
        footer={
          <>
            <Button variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button variant="danger" disabled={!phone.trim()} loading={add.isPending} onClick={() => add.mutate()}>
              Suppress number
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label="Phone number" htmlFor="dnc-phone" required>
            <Input id="dnc-phone" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+1 415 555 0123" autoFocus />
          </Field>
          <Field label="Reason" htmlFor="dnc-reason">
            <Input id="dnc-reason" value={reason} onChange={(e) => setReason(e.target.value)} />
          </Field>
          <p className="text-xs text-ink-500">Matching contacts are marked as consent revoked and removed from pending campaign queues.</p>
        </div>
      </Modal>
    </Card>
  );
}

export default function ContactsList() {
  const nav = useNavigate();
  const { can } = useAuth();
  const [sp, setSp] = useSearchParams();
  const tab = sp.get('tab') === 'dnc' ? 'dnc' : 'contacts';
  const [adding, setAdding] = useState(false);
  const [exporting, setExporting] = useState(false);
  const exportCsv = async () => {
    setExporting(true);
    try {
      const f: Record<string, string> = {};
      for (const k of ['q', 'tag', 'stage', 'consent', 'temperature', 'archived']) if (sp.get(k)) f[k] = sp.get(k)!;
      await api.download('/contacts/export/csv', f, `contacts-${new Date().toISOString().slice(0, 10)}.csv`);
      toast.success('Export downloaded');
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setExporting(false);
    }
  };
  return (
    <div>
      <PageHeader
        title="Contacts"
        description="Every lead and customer your agents can call — with consent, do-not-call status and lead scores."
        actions={
          <>
            {can('contacts.export') && tab === 'contacts' && (
              <Button variant="outline" icon={Download} loading={exporting} onClick={exportCsv}>
                Export
              </Button>
            )}
            {can('contacts.manage') && (
              <>
                <Button variant="outline" icon={Upload} onClick={() => nav('/app/contacts/import')}>
                  Import CSV
                </Button>
                <Button icon={Plus} onClick={() => setAdding(true)}>
                  Add contact
                </Button>
              </>
            )}
          </>
        }
      />
      <Tabs
        className="mb-5"
        value={tab}
        onChange={(id) => {
          const n = new URLSearchParams();
          if (id === 'dnc') n.set('tab', 'dnc');
          setSp(n, { replace: true });
        }}
        tabs={[
          { id: 'contacts', label: 'Contacts', icon: Users },
          { id: 'dnc', label: 'Do-not-call list', icon: Ban },
        ]}
      />
      {tab === 'contacts' ? <ContactsTab /> : <SuppressionTab />}
      <ContactFormModal open={adding} onClose={() => setAdding(false)} onSaved={(c) => nav(`/app/contacts/${c.id}`)} />
      <p className="mt-4 text-center text-xs text-ink-400">
        Need to bring contacts in bulk? <Link className="font-medium text-brand-700 hover:underline" to="/app/contacts/import">Use the CSV import wizard</Link> — it validates numbers, flags unknown consent and skips do-not-call entries.
      </p>
    </div>
  );
}
