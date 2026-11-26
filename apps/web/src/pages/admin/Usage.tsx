import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Activity, CircleDollarSign, Clock, Coins } from 'lucide-react';
import { api } from '../../lib/api';
import { CHART, fmtDate, formatMoney, formatNumber, titleCase } from '../../lib/format';
import { Badge, Card, CardHeader, DataTable, ErrorState, KpiCard, PageHeader, Segmented, Skeleton, TrendChart } from '../../components/ui';
import { TableCard } from './admin-shared';

export default function AdminUsage() {
  const [days, setDays] = useState('30');
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['admin-usage', days], queryFn: () => api.get('/admin/usage', { days }) });
  if (error) return <ErrorState error={error} onRetry={refetch} />;
  const sum = (k: string) => (data?.byTenant ?? []).reduce((a: number, t: any) => a + (t[k] ?? 0), 0);
  return (
    <div>
      <PageHeader
        title="Usage & Costs"
        description="Platform credits consumed vs. estimated provider costs (Twilio / ElevenLabs / OpenAI). Provider charges are billed by providers directly."
        actions={<Segmented value={days} onChange={setDays} options={[{ value: '7', label: '7 days' }, { value: '30', label: '30 days' }, { value: '90', label: '90 days' }]} />}
      />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard loading={isLoading} label="Billable minutes" value={formatNumber(sum('minutes'))} icon={Clock} />
        <KpiCard loading={isLoading} label="Credits consumed" value={formatNumber(sum('credits'))} icon={Coins} tone="cyan" />
        <KpiCard loading={isLoading} label="Est. provider cost" value={formatMoney(sum('providerCost'))} icon={Activity} tone="amber" />
        <KpiCard loading={isLoading} label="Revenue collected" value={formatMoney(sum('revenue'))} icon={CircleDollarSign} tone="green" />
      </div>
      <Card className="mt-6">
        <CardHeader title="Daily usage" description="Minutes and credits per day" icon={Activity} />
        {isLoading ? <Skeleton className="h-[260px]" /> : <TrendChart data={data?.daily ?? []} xKey="date" xFormatter={(v) => fmtDate(v, { month: 'short', day: 'numeric' })} series={[{ key: 'minutes', name: 'Minutes', color: CHART.primary }, { key: 'credits', name: 'Credits', color: CHART.cyan }]} />}
      </Card>
      <div className="mt-6 grid gap-6 xl:grid-cols-3">
        <TableCard toolbar={<span className="font-semibold text-ink-900">By provider</span>}>
          <DataTable
            rows={data?.byProvider}
            loading={isLoading}
            rowKey={(r: any) => r.provider + r.usageType}
            dense
            columns={[
              { key: 'p', header: 'Provider', cell: (r) => <Badge tone={r.provider === 'simulator' ? 'amber' : 'brand'}>{titleCase(r.provider)}</Badge> },
              { key: 't', header: 'Usage', cell: (r) => <span className="text-xs text-ink-600">{titleCase(r.usageType)}</span> },
              { key: 'q', header: 'Quantity', align: 'right', cell: (r) => formatNumber(Math.round(r.quantity)) },
              { key: 'c', header: 'Est. cost', align: 'right', cell: (r) => formatMoney(r.cost) },
            ]}
          />
        </TableCard>
        <div className="xl:col-span-2">
          <TableCard toolbar={<span className="font-semibold text-ink-900">By tenant</span>}>
            <DataTable
              rows={data?.byTenant}
              loading={isLoading}
              rowKey={(r: any) => r.tenantId}
              dense
              columns={[
                { key: 'n', header: 'Tenant', cell: (r) => <Link to={`/admin/tenants/${r.tenantId}`} className="font-medium text-ink-900 hover:text-brand-700">{r.name}</Link> },
                { key: 'calls', header: 'Calls', align: 'right', cell: (r) => formatNumber(r.calls) },
                { key: 'min', header: 'Minutes', align: 'right', cell: (r) => formatNumber(r.minutes) },
                { key: 'cr', header: 'Credits', align: 'right', cell: (r) => formatNumber(r.credits) },
                { key: 'pc', header: 'Provider cost', align: 'right', cell: (r) => formatMoney(r.providerCost) },
                { key: 'rev', header: 'Revenue', align: 'right', cell: (r) => formatMoney(r.revenue) },
                { key: 'm', header: 'Margin', align: 'right', cell: (r) => {
                  const m = r.revenue - r.providerCost;
                  return <Badge tone={r.revenue === 0 && r.providerCost === 0 ? 'gray' : m >= 0 ? 'green' : 'red'}>{formatMoney(m)}</Badge>;
                } },
              ]}
            />
          </TableCard>
        </div>
      </div>
    </div>
  );
}
