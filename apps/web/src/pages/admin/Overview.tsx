import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Activity, AlertTriangle, Building2, CircleDollarSign, Clock, CreditCard, Database, ListChecks, PhoneCall, PhoneOff, Server, Users, Webhook } from 'lucide-react';
import { api } from '../../lib/api';
import { CHART, fmtDate, formatMoney, formatNumber, formatPercent } from '../../lib/format';
import { Badge, BarList, BarsChart, Card, CardHeader, DonutChart, ErrorState, KpiCard, PageHeader, Skeleton, StatRow, StatusBadge, TrendChart } from '../../components/ui';
import { fmtUptime } from './admin-shared';

export default function AdminOverview() {
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['admin-overview'], queryFn: () => api.get('/admin/overview'), refetchInterval: 30_000 });
  if (error) return <ErrorState error={error} onRetry={refetch} />;
  const d = data;
  const providerPills = [
    { key: 'twilio', label: 'Twilio' },
    { key: 'elevenlabs', label: 'ElevenLabs' },
    { key: 'openai', label: 'OpenAI' },
    { key: 'stripe', label: 'Stripe' },
  ].map((p) => {
    const accounts = (d?.providers ?? []).filter((a: any) => a.provider === p.key);
    const healthy = accounts.some((a: any) => a.status === 'active' && a.lastHealthStatus !== 'unhealthy');
    const connected = d?.envProviders?.[p.key] || healthy;
    const unhealthy = accounts.length > 0 && accounts.every((a: any) => a.status === 'unhealthy');
    return { ...p, connected, unhealthy, count: accounts.length };
  });
  const queueBy = (s: string) => (d?.queue ?? []).find((q: any) => q.status === s)?.n ?? 0;
  const connRate = d?.calls?.total ? d.calls.connected / d.calls.total : 0;
  return (
    <div>
      <PageHeader
        title="Super Admin Dashboard"
        description="Platform health, revenue and usage across every workspace."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {providerPills.map((p) => (
              <Badge key={p.key} tone={p.unhealthy ? 'red' : p.connected ? 'green' : 'gray'} dot>
                {p.label} {p.unhealthy ? 'unhealthy' : p.connected ? 'connected' : 'not configured'}
              </Badge>
            ))}
            {d?.system?.simulator && <Badge tone="amber">Call simulator on</Badge>}
            {d?.system?.sandboxPayments && <Badge tone="blue">Sandbox payments</Badge>}
          </div>
        }
      />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard loading={isLoading} label="Tenants" value={formatNumber(d?.tenants?.total)} icon={Building2} hint={`${d?.tenants?.active ?? 0} active · ${d?.tenants?.trial ?? 0} trial · ${d?.tenants?.suspended ?? 0} at risk`} />
        <KpiCard loading={isLoading} label="Monthly recurring revenue" value={formatMoney(d?.subscriptions?.mrr ?? 0)} icon={CircleDollarSign} tone="green" hint={`${d?.subscriptions?.active ?? 0} active subscriptions`} />
        <KpiCard loading={isLoading} label="Revenue (30 days)" value={formatMoney(d?.revenue?.last30 ?? 0)} icon={CreditCard} tone="cyan" hint={`${formatMoney(d?.revenue?.total ?? 0)} lifetime`} />
        <KpiCard loading={isLoading} label="Users" value={formatNumber(d?.users?.total)} icon={Users} tone="pink" hint={`${d?.tenants?.new30 ?? 0} new workspaces in 30d`} />
        <KpiCard loading={isLoading} label="Calls (30 days)" value={formatNumber(d?.calls?.total)} icon={PhoneCall} hint={`${formatPercent(connRate)} connection rate`} />
        <KpiCard loading={isLoading} label="Billable minutes" value={formatNumber(d?.calls?.minutes)} icon={Clock} tone="blue" hint={`Provider cost ${formatMoney(d?.calls?.providerCost ?? 0)}`} />
        <KpiCard loading={isLoading} label="Failed calls" value={formatNumber(d?.calls?.failed)} icon={PhoneOff} tone="amber" hint="Provider/carrier failures" />
        <KpiCard loading={isLoading} label="Live calls now" value={formatNumber(d?.calls?.active)} icon={Activity} tone="green" hint={<Link to="/admin/queue" className="text-brand-700 hover:underline">Open live monitor</Link>} />
      </div>

      <div className="mt-6 grid gap-6 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader title="Call volume" description="All tenants, last 30 days" icon={PhoneCall} />
          {isLoading ? <Skeleton className="h-[260px]" /> : <TrendChart data={d?.trend ?? []} xKey="date" xFormatter={(v) => fmtDate(v, { month: 'short', day: 'numeric' })} series={[{ key: 'calls', name: 'Attempted', color: CHART.primary }, { key: 'connected', name: 'Connected', color: CHART.cyan }]} />}
        </Card>
        <Card>
          <CardHeader title="Plan distribution" description="Workspaces by plan" icon={CreditCard} />
          {isLoading ? <Skeleton className="h-[220px]" /> : <DonutChart data={(d?.planDistribution ?? []).filter((p: any) => p.count > 0).map((p: any) => ({ name: p.name, value: p.count }))} centerLabel="tenants" />}
        </Card>
        <Card className="xl:col-span-2">
          <CardHeader title="Revenue" description="Paid invoices per day (30 days)" icon={CircleDollarSign} />
          {isLoading ? (
            <Skeleton className="h-[240px]" />
          ) : (
            <BarsChart height={240} data={(d?.revenueTrend ?? []).map((r: any) => ({ ...r, amount: r.amount / 100 }))} xKey="date" series={[{ key: 'amount', name: 'Revenue', color: CHART.green }]} valueFormatter={(v) => formatMoney(v * 100)} />
          )}
        </Card>
        <Card>
          <CardHeader title="Top tenants" description="By calls in 30 days" icon={Building2} />
          <BarList items={(d?.topTenants ?? []).map((t: any) => ({ label: <Link className="hover:text-brand-700" to={`/admin/tenants/${t.id}`}>{t.name}</Link>, value: t.calls, sub: `${formatNumber(t.minutes)} min` }))} />
        </Card>
        <Card>
          <CardHeader title="Queue health" icon={ListChecks} actions={<Link to="/admin/queue" className="text-sm font-medium text-brand-700 hover:underline">Open queue</Link>} />
          <div className="grid grid-cols-2 gap-3">
            {['pending', 'running', 'completed', 'failed'].map((s) => (
              <div key={s} className="rounded-xl border border-ink-100 bg-ink-50/60 p-3">
                <StatusBadge status={s === 'running' ? 'processing' : s} label={s[0]!.toUpperCase() + s.slice(1)} />
                <div className="mt-2 font-display text-2xl font-bold text-ink-950">{formatNumber(queueBy(s))}</div>
              </div>
            ))}
          </div>
          {queueBy('failed') > 0 && (
            <p className="mt-3 flex items-center gap-1.5 text-xs text-amber-700">
              <AlertTriangle size={13} /> Failed jobs are in the dead-letter queue and can be retried.
            </p>
          )}
        </Card>
        <Card>
          <CardHeader title="Webhooks & providers" icon={Webhook} />
          <StatRow label="Failed webhook deliveries" value={<Link className="text-brand-700 hover:underline" to="/admin/webhooks">{formatNumber(d?.failedWebhooks)}</Link>} />
          <StatRow label="Platform provider accounts" value={formatNumber(d?.providers?.length)} />
          {(d?.providers ?? []).slice(0, 5).map((p: any) => (
            <StatRow key={p.label + p.provider} label={`${p.provider} · ${p.label}`} value={<StatusBadge status={p.lastHealthStatus ?? p.status} />} />
          ))}
          <Link to="/admin/providers" className="mt-2 inline-block text-sm font-medium text-brand-700 hover:underline">
            Manage providers
          </Link>
        </Card>
        <Card>
          <CardHeader title="System" icon={Server} />
          <StatRow label={<span className="flex items-center gap-1.5"><Database size={14} /> Database</span>} value={d?.system?.database === 'pglite' ? 'Embedded PGlite' : 'PostgreSQL'} />
          <StatRow label="Node.js" value={d?.system?.node ?? '—'} />
          <StatRow label="API uptime" value={d ? fmtUptime(d.system.uptimeSec) : '—'} />
          <StatRow label="Telephony mode" value={d?.system?.simulator ? <Badge tone="amber">Simulator fallback</Badge> : <Badge tone="green">Live only</Badge>} />
          <StatRow label="Payments mode" value={d?.system?.sandboxPayments ? <Badge tone="blue">Sandbox enabled</Badge> : <Badge tone="green">Live gateways</Badge>} />
        </Card>
      </div>
    </div>
  );
}
