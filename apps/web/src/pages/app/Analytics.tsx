import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, keepPreviousData } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowDownRight, ArrowUpRight, BarChart3, CalendarCheck, ChevronDown, Clock, Coins, Download, FileDown, Hash, Info, PhoneCall, PhoneForwarded, Sparkles, Target } from 'lucide-react';
import { api, errorMessage } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { CHART, cn, fmtDate, formatDuration, formatMoney, formatNumber, formatPercent, titleCase } from '../../lib/format';
import { BarList, Button, Card, CardHeader, DonutChart, EmptyState, ErrorState, KpiCard, PageHeader, PermissionDenied, Segmented, Skeleton, StatusBadge, TrendChart } from '../../components/ui';
import { dispositionLabel } from './calls/CallsList';

interface Totals {
  attempted: number;
  connected: number;
  completed: number;
  failed: number;
  totalDuration: number;
  avgDuration: number;
  qualified: number;
  appointments: number;
  providerCost: number;
  creditsConsumed: number;
  connectionRate: number;
  completionRate: number;
  qualifiedRate: number;
}
interface Overview {
  range: { from: string; to: string; timezone: string };
  current: Totals;
  previous: Totals;
  trend: { date: string; attempted: number; connected: number; qualified: number; minutes: number }[];
  dispositions: { key: string | null; n: number }[];
  sentiment: { key: string | null; n: number }[];
  temperatures: { key: string | null; n: number }[];
  campaigns: { id: string; name: string; status: string; attempted: number; connected: number; qualified: number; appointments: number }[];
  agents: { id: string; name: string; calls: number; connected: number; avgScore: number; avgDuration: number }[];
  heatmap: { dow: number; hour: number; attempted: number; connected: number }[];
  upcomingAppointments: number;
  definitions: Record<string, string>;
}

const delta = (cur: number, prev: number) => (prev ? (cur - prev) / prev : null);

interface KeywordStats {
  analyzedCalls: number;
  previousAnalyzedCalls: number;
  items: { keyword: string; count: number; previous: number; change: number | null; share: number }[];
}

/** Top topics across analyzed calls; each keyword links to the calls that mention it. */
function KeywordPanel({ days }: { days: string }) {
  const [channel, setChannel] = useState<'all' | 'phone' | 'widget'>('all');
  const q = useQuery({
    queryKey: ['analytics-keywords', days, channel],
    queryFn: () => api.get<KeywordStats>('/analytics/keywords', { days, limit: 24, channel: channel === 'all' ? undefined : channel }),
    placeholderData: keepPreviousData,
  });
  const items = q.data?.items ?? [];
  const max = Math.max(1, ...items.map((i) => i.count));
  const ranked = items.slice(0, 10);
  return (
    <Card className="mb-6">
      <CardHeader
        icon={Hash}
        title="Top keywords"
        description={q.data ? `Topics mentioned across ${formatNumber(q.data.analyzedCalls)} analyzed conversations · change vs previous ${days} days` : 'Topics mentioned across analyzed conversations'}
        actions={
          <Segmented
            size="sm"
            value={channel}
            onChange={setChannel}
            options={[
              { value: 'all', label: 'All' },
              { value: 'phone', label: 'Phone' },
              { value: 'widget', label: 'Widget' },
            ]}
          />
        }
      />
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : q.isLoading ? (
        <Skeleton className="h-[180px]" />
      ) : !items.length ? (
        <EmptyState icon={Sparkles} title="No keywords yet" description="Keywords are extracted automatically from every analyzed conversation." />
      ) : (
        <div className="grid gap-6 lg:grid-cols-2">
          <div className="flex flex-wrap content-start items-center gap-2" aria-label="Keyword cloud">
            {items.map((k) => {
              const w = k.count / max;
              return (
                <Link
                  key={k.keyword}
                  to={`/app/calls?q=${encodeURIComponent(k.keyword)}`}
                  title={`${k.count} conversation${k.count === 1 ? '' : 's'} mention “${k.keyword}” — view calls`}
                  className="max-w-full truncate rounded-full px-3 py-1 font-medium text-brand-800 ring-1 ring-brand-200 transition hover:bg-brand-100 hover:ring-brand-400"
                  style={{ fontSize: `${(12 + w * 8).toFixed(1)}px`, background: `rgb(124 58 237 / ${(0.05 + w * 0.2).toFixed(2)})` }}
                >
                  {k.keyword}
                </Link>
              );
            })}
          </div>
          <ol className="space-y-2">
            {ranked.map((k, i) => (
              <li key={k.keyword} className="grid grid-cols-[1.25rem_minmax(0,1fr)_auto] items-center gap-2 text-sm">
                <span className="text-right text-xs tabular-nums text-ink-400">{i + 1}</span>
                <Link to={`/app/calls?q=${encodeURIComponent(k.keyword)}`} className="group min-w-0">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="truncate font-medium text-ink-800 group-hover:text-brand-700">{k.keyword}</span>
                    <span className="shrink-0 text-xs tabular-nums text-ink-500">{formatNumber(k.count)} · {formatPercent(k.share, 0)}</span>
                  </div>
                  <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-ink-100">
                    <div className="h-full rounded-full bg-gradient-to-r from-brand-600 to-accent-500" style={{ width: `${(k.count / max) * 100}%` }} />
                  </div>
                </Link>
                <span className={cn('inline-flex w-14 items-center justify-end gap-0.5 text-xs font-semibold tabular-nums', k.change == null ? 'text-brand-600' : k.change >= 0 ? 'text-emerald-600' : 'text-red-600')}>
                  {k.change == null ? 'new' : (
                    <>
                      {k.change >= 0 ? <ArrowUpRight size={13} /> : <ArrowDownRight size={13} />}
                      {Math.abs(Math.round(k.change * 100))}%
                    </>
                  )}
                </span>
              </li>
            ))}
          </ol>
        </div>
      )}
    </Card>
  );
}
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function Heatmap({ cells }: { cells: Overview['heatmap'] }) {
  const map = new Map(cells.map((c) => [`${c.dow}:${c.hour}`, c]));
  const hours = Array.from({ length: 24 }, (_, h) => h);
  const color = (c?: { attempted: number; connected: number }) => {
    if (!c || !c.attempted) return 'rgb(238 240 246)';
    const r = c.connected / c.attempted;
    const alpha = 0.18 + r * 0.82;
    return `rgb(124 58 237 / ${alpha.toFixed(2)})`;
  };
  const order = [1, 2, 3, 4, 5, 6, 0];
  return (
    <div className="vp-scroll overflow-x-auto">
      <div className="min-w-[640px]">
        <div className="mb-1 ml-10 grid grid-cols-24 gap-[3px]" style={{ gridTemplateColumns: 'repeat(24, minmax(0, 1fr))' }}>
          {hours.map((h) => (
            <span key={h} className="text-center text-[10px] text-ink-400">
              {h % 3 === 0 ? `${h}h` : ''}
            </span>
          ))}
        </div>
        {order.map((d) => (
          <div key={d} className="mb-[3px] flex items-center gap-2">
            <span className="w-8 text-right text-[11px] font-medium text-ink-500">{DOW[d]}</span>
            <div className="grid flex-1 gap-[3px]" style={{ gridTemplateColumns: 'repeat(24, minmax(0, 1fr))' }}>
              {hours.map((h) => {
                const c = map.get(`${d}:${h}`);
                const label = c?.attempted ? `${DOW[d]} ${h}:00 — ${c.connected}/${c.attempted} connected (${Math.round((c.connected / c.attempted) * 100)}%)` : `${DOW[d]} ${h}:00 — no calls`;
                return <div key={h} title={label} aria-label={label} className="aspect-square rounded-[4px] transition hover:ring-2 hover:ring-brand-300" style={{ background: color(c) }} />;
              })}
            </div>
          </div>
        ))}
        <div className="ml-10 mt-3 flex items-center gap-2 text-[11px] text-ink-500">
          <span>Lower connection rate</span>
          <span className="h-2.5 w-32 rounded-full" style={{ background: 'linear-gradient(90deg, rgb(124 58 237 / 0.18), rgb(124 58 237 / 1))' }} />
          <span>Higher</span>
          <span className="ml-3 inline-flex items-center gap-1">
            <span className="h-2.5 w-2.5 rounded-[3px] bg-ink-100" /> No calls
          </span>
        </div>
      </div>
    </div>
  );
}

export default function Analytics() {
  const { can } = useAuth();
  const [days, setDays] = useState('30');
  const [showDefs, setShowDefs] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);
  const q = useQuery({ queryKey: ['analytics-overview', days], queryFn: () => api.get<Overview>('/analytics/overview', { days }), placeholderData: keepPreviousData, enabled: can('analytics.view') });
  if (!can('analytics.view')) return <PermissionDenied what="analytics" />;

  const d = q.data;
  const c = d?.current;
  const p = d?.previous;
  const loading = q.isLoading;
  const xFmt = (v: string) => fmtDate(`${v}T12:00:00Z`, { month: 'short', day: 'numeric' });
  const sentimentColors: Record<string, string> = { positive: CHART.green, neutral: CHART.muted, negative: CHART.red };
  const tempColors: Record<string, string> = { hot: CHART.red, warm: CHART.amber, cold: CHART.blue };
  const dispositions = (d?.dispositions ?? []).filter((x) => x.key).sort((a, b) => b.n - a.n);

  return (
    <div>
      <PageHeader
        title="Analytics"
        description={d ? `Call performance, lead quality and usage · ${fmtDate(d.range.from)} – ${fmtDate(d.range.to)} · daily buckets in ${d.range.timezone}` : 'Call performance, lead quality and usage.'}
        actions={
          <>
            <Segmented
              value={days}
              onChange={setDays}
              options={[
                { value: '7', label: '7 days' },
                { value: '30', label: '30 days' },
                { value: '90', label: '90 days' },
              ]}
            />
            <Button
              variant="outline"
              icon={Download}
              loading={exporting}
              onClick={async () => {
                setExporting(true);
                try {
                  await api.download('/analytics/export', { days }, `analytics-${days}d.csv`);
                  toast.success('Export downloaded');
                } catch (e) {
                  toast.error(errorMessage(e));
                } finally {
                  setExporting(false);
                }
              }}
            >
              Export CSV
            </Button>
            <Button
              variant="outline"
              icon={FileDown}
              loading={exportingPdf}
              onClick={async () => {
                setExportingPdf(true);
                try {
                  await api.download('/reports/analytics.pdf', { days }, `analytics-${days}d.pdf`);
                  toast.success('PDF report downloaded');
                } catch (e) {
                  toast.error(errorMessage(e));
                } finally {
                  setExportingPdf(false);
                }
              }}
            >
              Export PDF
            </Button>
          </>
        }
      />
      {q.isError ? (
        <Card>
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        </Card>
      ) : (
        <>
          <div className="mb-6 grid grid-cols-2 gap-4 md:grid-cols-3 2xl:grid-cols-6">
            <KpiCard label="Calls attempted" value={formatNumber(c?.attempted)} icon={PhoneCall} loading={loading} delta={c && p ? delta(c.attempted, p.attempted) : null} hint="vs previous period" />
            <KpiCard label="Connection rate" value={formatPercent(c?.connectionRate)} icon={PhoneForwarded} tone="cyan" loading={loading} delta={c && p ? delta(c.connectionRate, p.connectionRate) : null} hint={c ? `${formatNumber(c.connected)} connected` : undefined} />
            <KpiCard label="Qualified rate" value={formatPercent(c?.qualifiedRate)} icon={Target} tone="pink" loading={loading} delta={c && p ? delta(c.qualifiedRate, p.qualifiedRate) : null} hint={c ? `${formatNumber(c.qualified)} qualified` : undefined} />
            <KpiCard label="Appointments" value={formatNumber(c?.appointments)} icon={CalendarCheck} tone="amber" loading={loading} delta={c && p ? delta(c.appointments, p.appointments) : null} hint={d ? `${d.upcomingAppointments} upcoming` : undefined} />
            <KpiCard label="Avg talk time" value={formatDuration(c?.avgDuration)} icon={Clock} tone="blue" loading={loading} delta={c && p ? delta(c.avgDuration, p.avgDuration) : null} hint={c ? `${Math.round((c.totalDuration ?? 0) / 60)} min total` : undefined} />
            <KpiCard label="Credits consumed" value={formatNumber(c?.creditsConsumed)} icon={Coins} tone="green" loading={loading} delta={c && p ? delta(c.creditsConsumed, p.creditsConsumed) : null} invertDelta hint={c ? `Provider est. ${formatMoney(c.providerCost)}` : undefined} />
          </div>

          <div className="mb-6 grid gap-6 xl:grid-cols-3">
            <Card className="xl:col-span-2">
              <CardHeader icon={BarChart3} title="Call volume & outcomes" description="Attempted, connected and qualified calls per day" />
              {loading ? <Skeleton className="h-[280px]" /> : d && d.trend.some((t) => t.attempted) ? (
                <TrendChart
                  height={280}
                  data={d.trend}
                  xKey="date"
                  xFormatter={xFmt}
                  series={[
                    { key: 'attempted', name: 'Attempted', color: CHART.light },
                    { key: 'connected', name: 'Connected', color: CHART.primary },
                    { key: 'qualified', name: 'Qualified', color: CHART.pink },
                  ]}
                />
              ) : (
                <EmptyState icon={BarChart3} title="No calls in this period" description="Run a campaign to start collecting analytics." />
              )}
            </Card>
            <Card>
              <CardHeader title="Call outcomes" description="Disposition of every attempted call" />
              {loading ? (
                <Skeleton className="h-[280px]" />
              ) : dispositions.length ? (
                <BarList items={dispositions.slice(0, 9).map((x, i) => ({ label: dispositionLabel(x.key), value: x.n, color: ['no_answer', 'busy', 'failed', 'do_not_call', 'not_interested'].includes(x.key!) ? CHART.muted : CHART.series[i % CHART.series.length] }))} />
              ) : (
                <p className="text-sm text-ink-500">No outcomes yet.</p>
              )}
            </Card>
          </div>

          <div className="mb-6 grid gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader title="Caller sentiment" description="AI-detected sentiment on connected calls" />
              {loading ? <Skeleton className="h-[200px]" /> : <DonutChart height={190} centerLabel="analyzed" data={(d?.sentiment ?? []).filter((x) => x.key).map((x) => ({ name: titleCase(x.key), value: x.n, color: sentimentColors[x.key!] }))} />}
            </Card>
            <Card>
              <CardHeader title="Lead temperature" description="Hot / warm / cold based on your agents’ qualification thresholds" />
              {loading ? <Skeleton className="h-[200px]" /> : <DonutChart height={190} centerLabel="scored leads" data={(d?.temperatures ?? []).filter((x) => x.key).sort((a, b) => ['hot', 'warm', 'cold'].indexOf(a.key!) - ['hot', 'warm', 'cold'].indexOf(b.key!)).map((x) => ({ name: titleCase(x.key), value: x.n, color: tempColors[x.key!] }))} />}
            </Card>
          </div>

          <div className="mb-6 grid gap-6 xl:grid-cols-3">
            <Card padded={false} className="xl:col-span-2">
              <div className="p-5 pb-0">
                <CardHeader title="Campaign performance" description="Calls in the selected period" />
              </div>
              <div className="vp-scroll overflow-x-auto">
                <table className="w-full min-w-[560px] text-sm">
                  <thead>
                    <tr className="border-y border-ink-100 bg-ink-50/70 text-left text-[11px] font-semibold uppercase tracking-wider text-ink-500">
                      <th className="px-5 py-2.5">Campaign</th>
                      <th className="px-3 py-2.5 text-right">Calls</th>
                      <th className="px-3 py-2.5">Connection rate</th>
                      <th className="px-3 py-2.5 text-right">Qualified</th>
                      <th className="px-5 py-2.5 text-right">Appts</th>
                    </tr>
                  </thead>
                  <tbody>
                    {loading && (
                      <tr>
                        <td colSpan={5} className="p-5">
                          <Skeleton className="h-24" />
                        </td>
                      </tr>
                    )}
                    {d?.campaigns.map((cp) => {
                      const rate = cp.attempted ? cp.connected / cp.attempted : 0;
                      return (
                        <tr key={cp.id} className="border-b border-ink-100 last:border-0 hover:bg-brand-50/30">
                          <td className="px-5 py-3">
                            <Link to={`/app/campaigns/${cp.id}`} className="font-medium text-ink-900 hover:text-brand-700">
                              {cp.name}
                            </Link>
                            <div className="mt-0.5">
                              <StatusBadge status={cp.status} />
                            </div>
                          </td>
                          <td className="px-3 py-3 text-right tabular-nums">{formatNumber(cp.attempted)}</td>
                          <td className="px-3 py-3">
                            <div className="flex items-center gap-2">
                              <div className="h-1.5 w-24 overflow-hidden rounded-full bg-ink-100">
                                <div className="h-full rounded-full bg-gradient-to-r from-brand-600 to-accent-500" style={{ width: `${rate * 100}%` }} />
                              </div>
                              <span className="text-xs font-medium text-ink-700">{formatPercent(rate, 0)}</span>
                            </div>
                          </td>
                          <td className="px-3 py-3 text-right tabular-nums">{formatNumber(cp.qualified)}</td>
                          <td className="px-5 py-3 text-right tabular-nums">{formatNumber(cp.appointments)}</td>
                        </tr>
                      );
                    })}
                    {!loading && !d?.campaigns.length && (
                      <tr>
                        <td colSpan={5} className="px-5 py-8 text-center text-ink-500">
                          No campaigns yet.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </Card>
            <Card>
              <CardHeader title="Agent performance" description="Connected calls · avg lead score" />
              {loading ? (
                <Skeleton className="h-[220px]" />
              ) : d?.agents.length ? (
                <BarList valueFormatter={formatNumber} items={d.agents.map((a) => ({ label: <Link to={`/app/agents/${a.id}`} className="hover:text-brand-700">{a.name}</Link>, value: a.connected, sub: `score ${a.avgScore} · ${formatDuration(a.avgDuration)}` }))} />
              ) : (
                <p className="text-sm text-ink-500">No agents yet.</p>
              )}
            </Card>
          </div>

          <KeywordPanel days={days} />

          <Card className="mb-6">
            <CardHeader title="Best time to call" description={`Connection rate by weekday and hour${d ? ` (${d.range.timezone})` : ''} — darker is better`} />
            {loading ? <Skeleton className="h-[220px]" /> : <Heatmap cells={d?.heatmap ?? []} />}
          </Card>

          <Card padded={false}>
            <button className="flex w-full items-center justify-between px-5 py-4 text-left" onClick={() => setShowDefs((s) => !s)} aria-expanded={showDefs}>
              <span className="flex items-center gap-2 text-sm font-semibold text-ink-900">
                <Info size={16} className="text-brand-600" /> Metric definitions
              </span>
              <ChevronDown size={18} className={cn('text-ink-400 transition', showDefs && 'rotate-180')} />
            </button>
            {showDefs && d && (
              <dl className="grid gap-x-8 gap-y-3 border-t border-ink-100 px-5 py-4 sm:grid-cols-2">
                {Object.entries(d.definitions).map(([k, v]) => (
                  <div key={k}>
                    <dt className="text-xs font-semibold uppercase tracking-wide text-ink-500">{titleCase(k.replace(/([A-Z])/g, ' $1'))}</dt>
                    <dd className="mt-0.5 text-sm text-ink-700">{v}</dd>
                  </div>
                ))}
              </dl>
            )}
          </Card>
        </>
      )}
    </div>
  );
}
