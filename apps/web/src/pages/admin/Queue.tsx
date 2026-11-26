import { useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Activity, HeartPulse, History, ListChecks, PhoneCall, RotateCcw, Trash2 } from 'lucide-react';
import { api, errorMessage, type Paged } from '../../lib/api';
import { cn, fmtDateTime, fmtRelative, formatDuration, formatNumber, titleCase } from '../../lib/format';
import { Badge, Button, DataTable, Drawer, EmptyState, ErrorState, PageHeader, Pagination, Select, StatRow, StatusBadge, Tabs, useConfirm } from '../../components/ui';
import { Code, JsonView, TableCard, useIsSuper } from './admin-shared';
import { LiveMonitor, QueueHealth } from './queue-monitor';

function JobsTab() {
  const isSuper = useIsSuper();
  const qc = useQueryClient();
  const confirm = useConfirm();
  const [status, setStatus] = useState('');
  const [queue, setQueue] = useState('');
  const [page, setPage] = useState(1);
  const [sel, setSel] = useState<any>(null);
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['admin-queue', status, queue, page], queryFn: () => api.get<Paged<any> & { stats: any[]; campaignQueue: any }>('/admin/queue', { status, queue, page, pageSize: 25 }), refetchInterval: 5000, placeholderData: keepPreviousData });
  const inv = () => qc.invalidateQueries({ queryKey: ['admin-queue'] });
  const retry = useMutation({ mutationFn: (id: string) => api.post(`/admin/queue/${id}/retry`), onSuccess: () => { toast.success('Job re-queued'); setSel(null); inv(); }, onError: (e) => toast.error(errorMessage(e)) });
  const discard = useMutation({ mutationFn: (id: string) => api.delete(`/admin/queue/${id}`), onSuccess: () => { toast.success('Job discarded'); setSel(null); inv(); }, onError: (e) => toast.error(errorMessage(e)) });
  const retryAll = useMutation({ mutationFn: () => api.post('/admin/queue/retry-failed'), onSuccess: (r: any) => { toast.success(`${r.count} failed job(s) re-queued`); inv(); }, onError: (e) => toast.error(errorMessage(e)) });
  const queues = [...new Set((data?.stats ?? []).map((s: any) => s.queue))].sort();
  const total = (st: string) => (data?.stats ?? []).filter((s: any) => s.status === st).reduce((a: number, s: any) => a + s.n, 0);
  return (
    <>
      <div className="mb-4 grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
        {['pending', 'running', 'completed', 'failed', 'dead'].map((st) => (
          <button key={st} onClick={() => { setStatus(status === st ? '' : st); setPage(1); }} className={cn('vp-card p-3 text-left transition hover:ring-2 hover:ring-brand-200', status === st && 'ring-2 ring-brand-500')}>
            <StatusBadge status={st === 'running' ? 'processing' : st} label={titleCase(st)} />
            <div className="mt-2 font-display text-2xl font-bold">{formatNumber(total(st))}</div>
          </button>
        ))}
        <div className="vp-card p-3">
          <Badge tone="brand">Campaign recipients</Badge>
          <div className="mt-2 text-sm"><b className="font-display text-2xl">{formatNumber(data?.campaignQueue?.pending)}</b> <span className="text-ink-500">waiting · {data?.campaignQueue?.inProgress ?? 0} dialing</span></div>
        </div>
      </div>
      <div className="mb-4 flex flex-wrap gap-2">
        {(data?.stats ?? []).map((s: any) => (
          <span key={s.queue + s.status} className="rounded-lg border border-ink-200 bg-white px-2 py-1 text-xs text-ink-600"><b className="text-ink-800">{s.queue}</b> · {s.status} · {s.n}</span>
        ))}
      </div>
      <TableCard
        toolbar={
          <>
            <Select aria-label="Queue" className="!w-44" value={queue} onChange={(e) => { setQueue(e.target.value); setPage(1); }}>
              <option value="">All queues</option>
              {queues.map((q) => <option key={q as string} value={q as string}>{q as string}</option>)}
            </Select>
            <Select aria-label="Status" className="!w-40" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
              <option value="">All statuses</option>
              {['pending', 'running', 'completed', 'failed', 'dead'].map((s) => <option key={s} value={s}>{s}</option>)}
            </Select>
            <span className="text-xs text-ink-500">Auto-refreshing every 5s</span>
            {isSuper && total('failed') > 0 && (
              <Button className="ml-auto" size="sm" icon={RotateCcw} loading={retryAll.isPending} onClick={async () => (await confirm({ title: `Retry ${total('failed')} failed jobs?`, message: 'Handlers are idempotent, so retries never duplicate calls, credits or webhooks.' })) && retryAll.mutate()}>Retry all failed</Button>
            )}
          </>
        }
        footer={data && <Pagination page={data.page} pageCount={data.pageCount} total={data.total} pageSize={data.pageSize} onPage={setPage} />}
      >
        {error ? <ErrorState error={error} onRetry={refetch} /> : (
          <DataTable
            rows={data?.items}
            loading={isLoading}
            rowKey={(r: any) => r.id}
            dense
            onRowClick={setSel}
            empty={<EmptyState icon={ListChecks} title="Queue is empty" />}
            columns={[
              { key: 'name', header: 'Job', cell: (j) => <Code>{j.name}</Code> },
              { key: 'queue', header: 'Queue', cell: (j) => <span className="text-ink-600">{j.queue}</span> },
              { key: 'status', header: 'Status', cell: (j) => <StatusBadge status={j.status === 'running' ? 'processing' : j.status} label={titleCase(j.status)} /> },
              { key: 'att', header: 'Attempts', align: 'right', cell: (j) => `${j.attempts}/${j.maxAttempts}` },
              { key: 'run', header: 'Run at', cell: (j) => <span className="text-ink-500">{fmtDateTime(j.runAt)}</span> },
              { key: 'tenant', header: 'Tenant', cell: (j) => j.tenantName ?? <span className="text-ink-400">Platform</span> },
              { key: 'err', header: 'Last error', cell: (j) => j.lastError ? <span className="line-clamp-1 max-w-[260px] text-xs text-red-600" title={j.lastError}>{j.lastError}</span> : '—' },
            ]}
          />
        )}
      </TableCard>
      <Drawer open={!!sel} onClose={() => setSel(null)} title={sel?.name} description={`Job ${sel?.id ?? ''}`}
        footer={isSuper && sel?.status === 'failed' && <><Button variant="outline" icon={Trash2} loading={discard.isPending} onClick={() => discard.mutate(sel.id)}>Discard</Button><Button icon={RotateCcw} loading={retry.isPending} onClick={() => retry.mutate(sel.id)}>Retry</Button></>}>
        {sel && (
          <div className="space-y-4">
            <div>
              <StatRow label="Status" value={<StatusBadge status={sel.status} />} />
              <StatRow label="Queue" value={sel.queue} />
              <StatRow label="Attempts" value={`${sel.attempts} of ${sel.maxAttempts}`} />
              <StatRow label="Created" value={fmtDateTime(sel.createdAt)} />
              <StatRow label="Run at" value={fmtDateTime(sel.runAt)} />
              <StatRow label="Completed" value={fmtDateTime(sel.completedAt)} />
              <StatRow label="Tenant" value={sel.tenantName ?? 'Platform'} />
            </div>
            {sel.lastError && <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{sel.lastError}</div>}
            <div><div className="mb-1.5 text-sm font-medium text-ink-700">Payload</div><JsonView value={sel.data} /></div>
          </div>
        )}
      </Drawer>
    </>
  );
}

function CallsTab() {
  const [page, setPage] = useState(1);
  const active = useQuery({ queryKey: ['admin-calls-active'], queryFn: () => api.get<Paged<any>>('/admin/calls', { active: 'true', pageSize: 50 }), refetchInterval: 5000 });
  const recent = useQuery({ queryKey: ['admin-calls', page], queryFn: () => api.get<Paged<any>>('/admin/calls', { page, pageSize: 25 }), refetchInterval: 5000, placeholderData: keepPreviousData });
  const cols = [
    { key: 'tenant', header: 'Tenant', cell: (c: any) => <span className="font-medium text-ink-900">{c.tenantName}</span> },
    { key: 'camp', header: 'Campaign / agent', cell: (c: any) => <div><div className="text-ink-800">{c.campaignName ?? (c.direction === 'inbound' ? 'Inbound' : 'Test call')}</div><div className="text-xs text-ink-500">{c.agentName ?? '—'}</div></div> },
    { key: 'status', header: 'Status', cell: (c: any) => <StatusBadge status={c.status} /> },
    { key: 'disp', header: 'Outcome', cell: (c: any) => (c.disposition ? <span className="text-xs text-ink-600">{titleCase(c.disposition)}</span> : '—') },
    { key: 'prov', header: 'Provider', cell: (c: any) => <Badge tone={c.provider === 'simulator' ? 'amber' : 'brand'}>{c.provider}</Badge> },
    { key: 'to', header: 'Number', cell: (c: any) => <span className="font-mono text-xs">{c.toNumber}</span> },
    { key: 'dur', header: 'Duration', align: 'right' as const, cell: (c: any) => formatDuration(c.durationSec) },
    { key: 'fail', header: 'Failure', cell: (c: any) => (c.failureReason ? <span className="line-clamp-1 max-w-[200px] text-xs text-red-600" title={c.failureReason}>{c.failureReason}</span> : '—') },
    { key: 'time', header: 'Started', cell: (c: any) => <span className="text-ink-500">{fmtRelative(c.createdAt)}</span> },
  ];
  return (
    <div className="space-y-6">
      <TableCard toolbar={<><span className="flex items-center gap-2 font-semibold text-ink-900"><span className="h-2 w-2 animate-[var(--animate-pulse-ring)] rounded-full bg-emerald-500" /> Live calls</span><Badge tone="green">{active.data?.total ?? 0}</Badge><span className="text-xs text-ink-500">Numbers are masked for platform staff</span></>}>
        {active.error ? <ErrorState error={active.error} /> : <DataTable rows={active.data?.items} loading={active.isLoading} rowKey={(r: any) => r.id} dense columns={cols} empty={<EmptyState icon={PhoneCall} title="No calls in progress" description="Calls appear here the moment a campaign dials." />} />}
      </TableCard>
      <TableCard toolbar={<span className="font-semibold text-ink-900">Recent calls (all tenants)</span>} footer={recent.data && <Pagination page={recent.data.page} pageCount={recent.data.pageCount} total={recent.data.total} pageSize={recent.data.pageSize} onPage={setPage} />}>
        {recent.error ? <ErrorState error={recent.error} /> : <DataTable rows={recent.data?.items} loading={recent.isLoading} rowKey={(r: any) => r.id} dense columns={cols} />}
      </TableCard>
    </div>
  );
}

export default function AdminQueue() {
  const [tab, setTab] = useState('live');
  return (
    <div>
      <PageHeader title="Calls & Queue" description="System-wide live call monitoring, queue health, stuck-work detection and dead-letter inspection across every tenant." />
      <Tabs
        className="mb-5"
        value={tab}
        onChange={setTab}
        tabs={[
          { id: 'live', label: 'Live monitor', icon: Activity },
          { id: 'health', label: 'Queue health', icon: HeartPulse },
          { id: 'jobs', label: 'Jobs', icon: ListChecks },
          { id: 'calls', label: 'Call history', icon: History },
        ]}
      />
      {tab === 'live' && <LiveMonitor />}
      {tab === 'health' && <QueueHealth />}
      {tab === 'jobs' && <JobsTab />}
      {tab === 'calls' && <CallsTab />}
    </div>
  );
}
