import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowLeftRight, CircleDollarSign, Phone, PhoneForwarded, PhoneIncoming, Plus } from 'lucide-react';
import { api, errorMessage } from '../../lib/api';
import { fmtDate, formatMoney, formatNumber, titleCase } from '../../lib/format';
import { Badge, Button, DataTable, EmptyState, ErrorState, Field, Input, KpiCard, Modal, PageHeader, SearchInput, Segmented, Select, StatusBadge, Textarea } from '../../components/ui';
import { dollarsToMinor, ReadOnlyNote, TableCard, useIsSuper } from './admin-shared';

export default function AdminNumbers() {
  const isSuper = useIsSuper();
  const qc = useQueryClient();
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['admin-numbers', status, q], queryFn: () => api.get('/admin/phone-numbers', { status, q }) });
  const [adding, setAdding] = useState(false);
  const [add, setAdd] = useState({ numberE164: '', country: 'US', provider: 'twilio', monthly: '1.15', friendlyName: '' });
  const [assigning, setAssigning] = useState<any>(null);
  const [tq, setTq] = useState('');
  const [tenantId, setTenantId] = useState<string>('');
  const [reason, setReason] = useState('');
  const tenants = useQuery({ queryKey: ['admin-tenant-search', tq], queryFn: () => api.get('/admin/tenants', { q: tq, pageSize: 8 }), enabled: !!assigning });

  const create = useMutation({
    mutationFn: () => api.post('/admin/phone-numbers', { numberE164: add.numberE164.trim(), country: add.country.toUpperCase(), provider: add.provider, monthlyCostMinor: dollarsToMinor(add.monthly), friendlyName: add.friendlyName || undefined }),
    onSuccess: () => {
      toast.success('Number added to the system pool');
      setAdding(false);
      qc.invalidateQueries({ queryKey: ['admin-numbers'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const assign = useMutation({
    mutationFn: (tid: string | null) => api.post(`/admin/phone-numbers/${assigning.id}/assign`, { tenantId: tid, reason }),
    onSuccess: () => {
      toast.success('Assignment updated');
      setAssigning(null);
      qc.invalidateQueries({ queryKey: ['admin-numbers'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const s = data?.summary;
  return (
    <div>
      <PageHeader title="Phone Inventory" description="System number pool and tenant assignments across all telephony providers." actions={isSuper ? <Button icon={Plus} onClick={() => { setAdd({ numberE164: '', country: 'US', provider: 'twilio', monthly: '1.15', friendlyName: '' }); setAdding(true); }}>Add system number</Button> : <ReadOnlyNote />} />
      <div className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard loading={isLoading} label="Total numbers" value={formatNumber(s?.total)} icon={Phone} />
        <KpiCard loading={isLoading} label="Assigned" value={formatNumber(s?.assigned)} icon={PhoneForwarded} tone="green" />
        <KpiCard loading={isLoading} label="Available in pool" value={formatNumber(s?.available)} icon={PhoneIncoming} tone="cyan" />
        <KpiCard loading={isLoading} label="Monthly carrier cost" value={formatMoney(s?.monthlyCostMinor ?? 0)} icon={CircleDollarSign} tone="amber" />
      </div>
      <TableCard
        toolbar={
          <>
            <Segmented value={status} onChange={setStatus} options={[{ value: '', label: 'All' }, { value: 'assigned', label: 'Assigned' }, { value: 'available', label: 'Available' }, { value: 'released', label: 'Released' }]} />
            <SearchInput value={q} onChange={setQ} placeholder="Search number…" className="w-full sm:w-60" />
          </>
        }
      >
        {error ? <ErrorState error={error} onRetry={refetch} /> : (
          <DataTable
            rows={data?.items}
            loading={isLoading}
            rowKey={(r: any) => r.id}
            empty={<EmptyState icon={Phone} title="No numbers" />}
            columns={[
              { key: 'n', header: 'Number', cell: (n) => <div><div className="font-mono font-semibold text-ink-900">{n.numberE164}</div><div className="text-xs text-ink-500">{n.friendlyName}</div></div> },
              { key: 'prov', header: 'Provider', cell: (n) => <Badge tone={n.provider === 'simulator' ? 'amber' : 'brand'}>{titleCase(n.provider)}</Badge> },
              { key: 'country', header: 'Country', cell: (n) => n.country },
              { key: 'caps', header: 'Capabilities', cell: (n) => <span className="text-xs text-ink-600">{[n.capabilities?.voice && 'Voice', n.capabilities?.sms && 'SMS'].filter(Boolean).join(' · ')}</span> },
              { key: 'status', header: 'Status', cell: (n) => <StatusBadge status={n.status === 'assigned' ? 'active' : n.status === 'available' ? 'ready' : 'archived'} label={titleCase(n.status)} /> },
              { key: 'tenant', header: 'Tenant', cell: (n) => n.tenantId ? <Link className="font-medium text-brand-700 hover:underline" to={`/admin/tenants/${n.tenantId}`}>{n.tenantName}</Link> : <span className="text-ink-400">System pool</span> },
              { key: 'cost', header: 'Monthly', align: 'right', cell: (n) => formatMoney(n.monthlyCostMinor, n.currency) },
              { key: 'since', header: 'Assigned', cell: (n) => <span className="text-ink-500">{n.assignedAt ? fmtDate(n.assignedAt) : '—'}</span> },
              ...(isSuper ? [{ key: 'act', header: '', align: 'right' as const, cell: (n: any) => n.status !== 'released' && <Button size="xs" variant="outline" icon={ArrowLeftRight} onClick={() => { setAssigning(n); setTenantId(n.tenantId ?? ''); setReason(''); setTq(''); }}>{n.tenantId ? 'Reassign' : 'Assign'}</Button> }] : []),
            ]}
          />
        )}
      </TableCard>

      <Modal open={adding} onClose={() => setAdding(false)} title="Add system number" description="Register a number you already own at the provider into the platform pool." icon={Phone}
        footer={<><Button variant="outline" onClick={() => setAdding(false)}>Cancel</Button><Button loading={create.isPending} disabled={!/^\+[1-9]\d{6,14}$/.test(add.numberE164.trim())} onClick={() => create.mutate()}>Add number</Button></>}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Number (E.164)" required hint="e.g. +14155550123" className="sm:col-span-2"><Input value={add.numberE164} onChange={(e) => setAdd({ ...add, numberE164: e.target.value })} placeholder="+14155550123" /></Field>
          <Field label="Country"><Input maxLength={2} value={add.country} onChange={(e) => setAdd({ ...add, country: e.target.value })} /></Field>
          <Field label="Provider"><Select value={add.provider} onChange={(e) => setAdd({ ...add, provider: e.target.value })}><option value="twilio">Twilio</option><option value="plivo">Plivo</option><option value="simulator">Simulator</option></Select></Field>
          <Field label="Monthly cost (USD)"><Input type="number" step="0.01" min={0} value={add.monthly} onChange={(e) => setAdd({ ...add, monthly: e.target.value })} /></Field>
          <Field label="Friendly name"><Input value={add.friendlyName} onChange={(e) => setAdd({ ...add, friendlyName: e.target.value })} placeholder="Pool — Seattle" /></Field>
        </div>
      </Modal>

      <Modal open={!!assigning} onClose={() => setAssigning(null)} title={`Assign ${assigning?.numberE164 ?? ''}`} description="Reassignment clears any inbound agent mapping and is audited." icon={ArrowLeftRight}
        footer={
          <>
            {assigning?.tenantId && <Button variant="outline" className="mr-auto" loading={assign.isPending} disabled={reason.length < 3} onClick={() => assign.mutate(null)}>Return to pool</Button>}
            <Button variant="outline" onClick={() => setAssigning(null)}>Cancel</Button>
            <Button loading={assign.isPending} disabled={!tenantId || reason.length < 3 || tenantId === assigning?.tenantId} onClick={() => assign.mutate(tenantId)}>Assign</Button>
          </>
        }>
        <div className="space-y-4">
          <SearchInput value={tq} onChange={setTq} placeholder="Find a tenant…" />
          <div className="vp-scroll max-h-56 space-y-1 overflow-y-auto rounded-xl border border-ink-100 p-1">
            {tenants.data?.items?.map((t: any) => (
              <button key={t.id} onClick={() => setTenantId(t.id)} className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-sm ${tenantId === t.id ? 'bg-brand-50 ring-1 ring-brand-300' : 'hover:bg-ink-50'}`}>
                <span className="font-medium text-ink-800">{t.name}</span>
                <StatusBadge status={t.status} />
              </button>
            ))}
            {tenants.data?.items?.length === 0 && <p className="p-3 text-sm text-ink-500">No tenants found.</p>}
          </div>
          <Field label="Reason" required><Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Customer requested a local Austin caller ID" /></Field>
        </div>
      </Modal>
    </div>
  );
}
