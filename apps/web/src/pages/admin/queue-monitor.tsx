import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Activity, AlertTriangle, ArrowDownLeft, ArrowUpRight, Gauge, Layers, PhoneCall, Server } from 'lucide-react';
import { api } from '../../lib/api';
import { cn, fmtDateTime, fmtRelative, formatDuration, formatNumber, formatPercent, titleCase } from '../../lib/format';
import { Badge, Callout, Card, CardHeader, DataTable, EmptyState, ErrorState, KpiCard, Progress, StatusBadge } from '../../components/ui';
import { Code, TableCard } from './admin-shared';

interface LiveCall {
  id: string;
  tenantName: string;
  agentName: string | null;
  campaignName: string | null;
  direction: string;
  channel: string;
  engine: string;
  status: string;
  provider: string;
  isTest: boolean;
  toNumber: string | null;
  startedAt: string | null;
  answeredAt: string | null;
  createdAt: string;
}
interface LiveResponse {
  serverTime: string;
  items: LiveCall[];
  perTenant: { tenantId: string; tenantName: string; tenantStatus: string; planName: string | null; active: number; limit: number; utilization: number; overLimit: boolean }[];
  global: { active: number; limit: number };
}
interface StatsResponse {
  serverTime: string;
  thresholds: { stalledLockMinutes: number; overdueMinutes: number; stuckCallMinutes: number };
  byQueue: { queue: string; pending: number; ready: number; scheduled: number; running: number; failed: number; dead: number; completed24h: number; oldestReadyAt: string | null }[];
  stuckJobs: { id: string; queue: string; name: string; status: string; attempts: number; maxAttempts: number; runAt: string; lockedAt: string | null; lockedBy: string | null; lastError: string | null; tenantName: string | null; reason: 'stalled_lock' | 'overdue' }[];
  stuckCalls: { id: string; tenantName: string; status: string; provider: string; channel: string; createdAt: string; updatedAt: string }[];
  worker: { lastCompletedAt: string | null; inProcess: boolean };
  campaignQueue: { pending: number; inProgress: number } | null;
}

/** Re-renders every second so durations tick between 3-second polls. */
function useNow(ms = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

export function LiveMonitor() {
  const { data, isLoading, error, refetch, dataUpdatedAt } = useQuery({ queryKey: ['admin-live-calls'], queryFn: () => api.get<LiveResponse>('/admin/live-calls'), refetchInterval: 3000 });
  const now = useNow();
  // Correct for clock skew between browser and server.
  const skew = data ? new Date(data.serverTime).getTime() - dataUpdatedAt : 0;
  const elapsed = (c: LiveCall) => Math.max(0, Math.floor((now + skew - new Date(c.answeredAt ?? c.startedAt ?? c.createdAt).getTime()) / 1000));
  const g = data?.global;
  const inbound = data?.items.filter((c) => c.direction === 'inbound').length ?? 0;
  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard label="Live calls" value={formatNumber(g?.active ?? 0)} icon={PhoneCall} tone="green" loading={isLoading} hint={g ? `of ${formatNumber(g.limit)} global limit` : undefined} />
        <KpiCard label="Global utilization" value={g ? formatPercent(g.limit ? g.active / g.limit : 0) : '—'} icon={Gauge} tone={g && g.active / Math.max(1, g.limit) > 0.85 ? 'amber' : 'brand'} loading={isLoading} />
        <KpiCard label="Inbound / outbound" value={data ? `${inbound} / ${data.items.length - inbound}` : '—'} icon={Activity} tone="cyan" loading={isLoading} />
        <KpiCard label="Tenants with live calls" value={formatNumber(data?.perTenant.length ?? 0)} icon={Layers} tone="blue" loading={isLoading} hint={data?.perTenant.some((t) => t.overLimit) ? 'Some tenants exceed plan concurrency' : undefined} />
      </div>
      <TableCard
        toolbar={
          <>
            <span className="flex items-center gap-2 font-semibold text-ink-900">
              <span className="h-2 w-2 animate-[var(--animate-pulse-ring)] rounded-full bg-emerald-500" /> Live calls across all tenants
            </span>
            <Badge tone="green">{data?.items.length ?? 0}</Badge>
            <span className="text-xs text-ink-500">Refreshes every 3s · numbers masked</span>
          </>
        }
      >
        {error ? (
          <ErrorState error={error} onRetry={refetch} />
        ) : (
          <DataTable
            rows={data?.items}
            loading={isLoading}
            rowKey={(r) => r.id}
            dense
            empty={<EmptyState icon={PhoneCall} title="No calls in progress" description="Calls from every workspace appear here the moment they start." />}
            columns={[
              { key: 'tenant', header: 'Tenant', cell: (c) => <span className="font-medium text-ink-900">{c.tenantName}</span> },
              { key: 'agent', header: 'Agent', cell: (c) => <div><div className="text-ink-800">{c.agentName ?? '—'}</div><div className="text-xs text-ink-500">{c.campaignName ?? (c.isTest ? 'Test call' : c.direction === 'inbound' ? 'Inbound' : '')}</div></div> },
              { key: 'dir', header: 'Direction', cell: (c) => <span className="inline-flex items-center gap-1 text-xs text-ink-700">{c.direction === 'inbound' ? <ArrowDownLeft size={13} className="text-cyan-600" /> : <ArrowUpRight size={13} className="text-brand-600" />}{titleCase(c.direction)}</span> },
              { key: 'channel', header: 'Channel', cell: (c) => <Badge tone="gray">{c.channel}</Badge> },
              { key: 'engine', header: 'Engine', cell: (c) => <span className="text-xs text-ink-600">{titleCase(c.engine.replace(/_/g, ' '))}</span> },
              { key: 'status', header: 'Status', cell: (c) => <StatusBadge status={c.status} /> },
              { key: 'prov', header: 'Provider', cell: (c) => <Badge tone={c.provider === 'simulator' ? 'amber' : 'brand'}>{c.provider}</Badge> },
              { key: 'dur', header: 'Duration', align: 'right', cell: (c) => <span className="font-mono text-xs tabular-nums text-ink-800">{formatDuration(elapsed(c))}</span> },
            ]}
          />
        )}
      </TableCard>
      <Card>
        <CardHeader title="Concurrency by tenant" description="Live calls versus each plan's concurrent-call limit." icon={Gauge} />
        {!data?.perTenant.length ? (
          <p className="py-6 text-center text-sm text-ink-500">No tenant has calls in progress.</p>
        ) : (
          <div className="space-y-3">
            {data.perTenant.map((t) => (
              <div key={t.tenantId}>
                <div className="mb-1 flex flex-wrap items-center justify-between gap-2 text-sm">
                  <span className="min-w-0 truncate font-medium text-ink-800">
                    {t.tenantName} <span className="text-xs font-normal text-ink-500">· {t.planName ?? 'No plan'}</span>
                  </span>
                  <span className={cn('text-xs font-semibold', t.overLimit ? 'text-red-600' : 'text-ink-600')}>
                    {t.active} / {t.limit}
                    {t.overLimit && ' · over limit'}
                  </span>
                </div>
                <Progress size="sm" value={Math.min(1, t.utilization)} tone={t.overLimit ? 'red' : t.utilization >= 0.8 ? 'amber' : 'brand'} />
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}

export function QueueHealth() {
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['admin-queue-stats'], queryFn: () => api.get<StatsResponse>('/admin/queue/stats'), refetchInterval: 5000 });
  if (error) return <ErrorState error={error} onRetry={refetch} />;
  const totals = (data?.byQueue ?? []).reduce((a, q) => ({ ready: a.ready + q.ready, running: a.running + q.running, failed: a.failed + q.failed, done: a.done + q.completed24h }), { ready: 0, running: 0, failed: 0, done: 0 });
  const stuck = (data?.stuckJobs.length ?? 0) + (data?.stuckCalls.length ?? 0);
  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard label="Ready to run" value={formatNumber(totals.ready)} icon={Layers} loading={isLoading} />
        <KpiCard label="Running" value={formatNumber(totals.running)} icon={Activity} tone="cyan" loading={isLoading} />
        <KpiCard label="Completed (24h)" value={formatNumber(totals.done)} icon={Server} tone="green" loading={isLoading} hint={data?.worker.lastCompletedAt ? `Last job ${fmtRelative(data.worker.lastCompletedAt)}` : 'No completed jobs yet'} />
        <KpiCard label="Stuck items" value={formatNumber(stuck)} icon={AlertTriangle} tone={stuck ? 'amber' : 'green'} loading={isLoading} hint={data ? `Locks > ${data.thresholds.stalledLockMinutes}m · overdue > ${data.thresholds.overdueMinutes}m` : undefined} />
      </div>
      {stuck > 0 && (
        <Callout tone="amber" icon={AlertTriangle} title="Stuck work detected">
          Stalled locks are released automatically when the worker restarts. Overdue jobs usually mean the worker is down or saturated; stuck calls have had no status update for {data?.thresholds.stuckCallMinutes} minutes.
        </Callout>
      )}
      <TableCard toolbar={<span className="font-semibold text-ink-900">Queue depth by queue</span>}>
        <DataTable
          rows={data?.byQueue}
          loading={isLoading}
          rowKey={(r) => r.queue}
          dense
          empty={<EmptyState icon={Layers} title="No jobs recorded yet" />}
          columns={[
            { key: 'q', header: 'Queue', cell: (q) => <Code>{q.queue}</Code> },
            { key: 'ready', header: 'Ready', align: 'right', cell: (q) => <span className={cn(q.ready > 50 && 'font-semibold text-amber-700')}>{formatNumber(q.ready)}</span> },
            { key: 'sched', header: 'Scheduled', align: 'right', cell: (q) => formatNumber(q.scheduled) },
            { key: 'run', header: 'Running', align: 'right', cell: (q) => formatNumber(q.running) },
            { key: 'fail', header: 'Failed', align: 'right', cell: (q) => <span className={cn(q.failed > 0 && 'font-semibold text-red-600')}>{formatNumber(q.failed)}</span> },
            { key: 'dead', header: 'Dead', align: 'right', cell: (q) => formatNumber(q.dead) },
            { key: 'done', header: 'Done 24h', align: 'right', cell: (q) => formatNumber(q.completed24h) },
            { key: 'oldest', header: 'Oldest ready', cell: (q) => (q.oldestReadyAt ? <span className="text-xs text-ink-500">{fmtRelative(q.oldestReadyAt)}</span> : '—') },
          ]}
        />
      </TableCard>
      <div className="grid gap-6 xl:grid-cols-2">
        <TableCard toolbar={<span className="font-semibold text-ink-900">Stuck jobs</span>}>
          <DataTable
            rows={data?.stuckJobs}
            loading={isLoading}
            rowKey={(r) => r.id}
            dense
            empty={<EmptyState icon={Server} title="No stuck jobs" description="Every job is progressing normally." />}
            columns={[
              { key: 'n', header: 'Job', cell: (j) => <div><Code>{j.name}</Code><div className="mt-0.5 text-xs text-ink-500">{j.queue} · {j.tenantName ?? 'Platform'}</div></div> },
              { key: 'r', header: 'Problem', cell: (j) => <Badge tone={j.reason === 'stalled_lock' ? 'red' : 'amber'}>{j.reason === 'stalled_lock' ? `Locked ${fmtRelative(j.lockedAt)}` : `Due ${fmtRelative(j.runAt)}`}</Badge> },
              { key: 'a', header: 'Attempts', align: 'right', cell: (j) => `${j.attempts}/${j.maxAttempts}` },
            ]}
          />
        </TableCard>
        <TableCard toolbar={<span className="font-semibold text-ink-900">Stuck calls</span>}>
          <DataTable
            rows={data?.stuckCalls}
            loading={isLoading}
            rowKey={(r) => r.id}
            dense
            empty={<EmptyState icon={PhoneCall} title="No stuck calls" />}
            columns={[
              { key: 't', header: 'Tenant', cell: (c) => <span className="font-medium text-ink-900">{c.tenantName}</span> },
              { key: 's', header: 'Status', cell: (c) => <StatusBadge status={c.status} /> },
              { key: 'p', header: 'Provider', cell: (c) => <span className="text-xs">{c.provider} · {c.channel}</span> },
              { key: 'u', header: 'Last update', cell: (c) => <span className="text-xs text-ink-500" title={fmtDateTime(c.updatedAt)}>{fmtRelative(c.updatedAt)}</span> },
            ]}
          />
        </TableCard>
      </div>
      {data?.campaignQueue && (
        <p className="text-xs text-ink-500">
          Campaign recipients: {formatNumber(data.campaignQueue.pending)} waiting · {formatNumber(data.campaignQueue.inProgress)} dialing · worker {data.worker.inProcess ? 'runs inside the API process' : 'runs as a separate process'}.
        </p>
      )}
    </div>
  );
}
