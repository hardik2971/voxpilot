import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowRight,
  Bot,
  CalendarCheck2,
  CheckCircle2,
  ChevronDown,
  Circle,
  Coins,
  Megaphone,
  PhoneCall,
  PhoneIncoming,
  PhoneOutgoing,
  Plus,
  Radio,
  Sparkles,
  Target,
  TrendingUp,
} from 'lucide-react';
import { DISPOSITION_LABELS, type CallDisposition } from '@voxpilot/shared';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useTenant } from '../../lib/hooks';
import { CHART, cn, fmtDate, fmtDateTime, fmtRelative, formatDuration, formatNumber, formatPercent, fullName } from '../../lib/format';
import { Avatar, Badge, Button, Callout, Card, CardHeader, DonutChart, EmptyState, ErrorState, KpiCard, Progress, Segmented, Skeleton, StatusBadge, TrendChart, Waveform } from '../../components/ui';

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
}

function delta(cur: number, prev: number) {
  if (!prev) return null;
  return (cur - prev) / prev;
}

function Onboarding() {
  const { data } = useQuery({ queryKey: ['onboarding'], queryFn: () => api.get('/tenants/current/onboarding') });
  const [open, setOpen] = useState(true);
  if (!data || data.completed === data.total) return null;
  const pct = data.completed / data.total;
  return (
    <Card className="mb-6 overflow-hidden !p-0">
      <button className="flex w-full items-center gap-4 px-5 py-4 text-left" onClick={() => setOpen((o) => !o)}>
        <span className="inline-flex h-11 w-11 items-center justify-center rounded-xl bg-gradient-to-br from-brand-500 to-accent-500 text-white shadow-[var(--shadow-glow)]">
          <Sparkles size={20} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="font-semibold text-ink-900">Get your AI calling live</div>
          <div className="text-sm text-ink-500">
            {data.completed} of {data.total} steps complete
          </div>
        </div>
        <div className="hidden w-48 sm:block">
          <Progress value={pct} />
        </div>
        <ChevronDown size={18} className={cn('text-ink-400 transition', open && 'rotate-180')} />
      </button>
      {open && (
        <div className="grid gap-px border-t border-ink-100 bg-ink-100 sm:grid-cols-2 xl:grid-cols-4">
          {data.steps.map((s: any) => (
            <Link key={s.key} to={s.link} className={cn('group flex gap-3 bg-white p-4 transition hover:bg-brand-50/40', s.done && 'opacity-70')}>
              {s.done ? <CheckCircle2 size={20} className="mt-0.5 shrink-0 text-emerald-500" /> : <Circle size={20} className="mt-0.5 shrink-0 text-ink-300 group-hover:text-brand-500" />}
              <span>
                <span className={cn('block text-sm font-semibold', s.done ? 'text-ink-500 line-through' : 'text-ink-900')}>{s.title}</span>
                <span className="block text-xs text-ink-500">{s.description}</span>
              </span>
            </Link>
          ))}
        </div>
      )}
    </Card>
  );
}

function LiveCalls() {
  const { data, isLoading } = useQuery({ queryKey: ['calls-active'], queryFn: () => api.get('/calls/active'), refetchInterval: 4000 });
  const items = data?.items ?? [];
  return (
    <Card>
      <CardHeader
        title={
          <span className="flex items-center gap-2">
            Live calls
            {items.length > 0 && (
              <Badge tone="green" dot pulse>
                {items.length} active
              </Badge>
            )}
          </span>
        }
        description="Calls in progress right now"
        icon={Radio}
        actions={
          <Link to="/app/calls" className="text-sm font-medium text-brand-700 hover:underline">
            All calls
          </Link>
        }
      />
      {isLoading ? (
        <Skeleton className="h-24" />
      ) : items.length === 0 ? (
        <div className="flex items-center gap-3 rounded-xl border border-dashed border-ink-200 px-4 py-5 text-sm text-ink-500">
          <PhoneCall size={18} className="text-ink-300" /> No calls in progress. Running campaigns dial automatically inside their calling window.
        </div>
      ) : (
        <ul className="space-y-2">
          {items.slice(0, 5).map((c: any) => (
            <li key={c.id}>
              <Link to={`/app/calls/${c.id}`} className="flex items-center gap-3 rounded-xl border border-ink-100 bg-gradient-to-r from-emerald-50/60 to-white px-3 py-2.5 transition hover:border-brand-200">
                <span className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-emerald-500 text-white">
                  <Waveform bars={4} className="h-4" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold text-ink-900">{fullName(c, c.toNumber)}</span>
                  <span className="block truncate text-xs text-ink-500">
                    {c.campaignName ?? 'Direct call'} · {c.agentName}
                  </span>
                </span>
                <StatusBadge status={c.status} />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

export default function Dashboard() {
  const { user, can } = useAuth();
  const nav = useNavigate();
  const { data: tenant } = useTenant();
  const [days, setDays] = useState<'7' | '30' | '90'>('30');
  const analytics = useQuery({ queryKey: ['analytics', days], queryFn: () => api.get('/analytics/overview', { days }), enabled: can('analytics.view') });
  const campaigns = useQuery({ queryKey: ['campaigns', 'dash'], queryFn: () => api.get('/campaigns', { pageSize: 5 }), enabled: can('campaigns.view') });
  const calls = useQuery({ queryKey: ['calls', 'recent'], queryFn: () => api.get('/calls', { pageSize: 6 }), enabled: can('calls.view'), refetchInterval: 10_000 });
  const appts = useQuery({ queryKey: ['appointments', 'upcoming'], queryFn: () => api.get('/appointments', { from: new Date().toISOString() }), enabled: can('leads.view') });
  const agents = useQuery({ queryKey: ['agents'], queryFn: () => api.get('/agents'), enabled: can('agents.view') });
  const integrations = useQuery({ queryKey: ['integrations'], queryFn: () => api.get('/integrations'), enabled: can('integrations.view') });

  const a = analytics.data;
  const cur = a?.current;
  const prev = a?.previous;
  const lowCredits = tenant && tenant.credits.available < tenant.lowCreditThreshold;
  const temps = (a?.temperatures ?? []).filter((t: any) => t.key);
  const tempColors: Record<string, string> = { hot: '#EF4444', warm: '#F59E0B', cold: '#3B82F6' };

  return (
    <div className="animate-[var(--animate-fade-in)]">
      <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-sm font-medium text-brand-700">{fmtDate(new Date(), { weekday: 'long', month: 'long', day: 'numeric' })}</p>
          <h1 className="mt-1 text-2xl font-bold text-ink-950 sm:text-[28px]">
            {greeting()}, {user?.name.split(' ')[0]} 👋
          </h1>
          <p className="mt-1 text-sm text-ink-500">Your AI calling operations at a glance.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Segmented size="sm" value={days} onChange={setDays} options={[{ value: '7', label: '7 days' }, { value: '30', label: '30 days' }, { value: '90', label: '90 days' }]} />
          {can('campaigns.manage') && (
            <Button icon={Plus} onClick={() => nav('/app/campaigns/new')}>
              New campaign
            </Button>
          )}
        </div>
      </div>

      <div className="mb-6 space-y-3">
        {tenant && tenant.complianceGaps.length > 0 && (
          <Callout
            tone="amber"
            icon={AlertTriangle}
            title="Outbound calling is blocked until compliance setup is complete"
            action={
              <Link to="/app/settings?tab=compliance">
                <Button size="sm" variant="outline">
                  Review
                </Button>
              </Link>
            }
          >
            {tenant.complianceGaps.join(' · ')}
          </Callout>
        )}
        {lowCredits && can('billing.view') && (
          <Callout
            tone="red"
            icon={Coins}
            title={`Low credits: ${formatNumber(tenant!.credits.available)} remaining`}
            action={
              <Link to="/app/billing">
                <Button size="sm">Add credits</Button>
              </Link>
            }
          >
            Campaigns pause automatically when credits run out.
          </Callout>
        )}
      </div>

      <Onboarding />

      {can('analytics.view') &&
        (analytics.error ? (
          <Card className="mb-6">
            <ErrorState error={analytics.error} onRetry={() => analytics.refetch()} />
          </Card>
        ) : (
          <>
            <div className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
              <KpiCard label="Total calls" value={formatNumber(cur?.attempted)} icon={PhoneCall} loading={analytics.isLoading} delta={cur && prev ? delta(cur.attempted, prev.attempted) : null} hint="vs previous period" />
              <KpiCard label="Qualified leads" value={formatNumber(cur?.qualified)} icon={Target} tone="green" loading={analytics.isLoading} delta={cur && prev ? delta(cur.qualified, prev.qualified) : null} hint={cur ? `${formatPercent(cur.qualifiedRate)} of connected` : undefined} />
              <KpiCard label="Connection rate" value={formatPercent(cur?.connectionRate)} icon={TrendingUp} tone="cyan" loading={analytics.isLoading} delta={cur && prev ? delta(cur.connectionRate, prev.connectionRate) : null} hint={cur ? `${formatNumber(cur.connected)} connected` : undefined} />
              <KpiCard label="Appointments" value={formatNumber(cur?.appointments)} icon={CalendarCheck2} tone="amber" loading={analytics.isLoading} delta={cur && prev ? delta(cur.appointments, prev.appointments) : null} hint={`${formatNumber(a?.upcomingAppointments)} upcoming`} />
            </div>

            <div className="mb-6 grid gap-6 xl:grid-cols-3">
              <Card className="xl:col-span-2">
                <CardHeader
                  title="Call performance"
                  description={`Attempted, connected and qualified calls · ${a?.range?.timezone ?? ''}`}
                  actions={
                    <Link to="/app/analytics">
                      <Button size="sm" variant="ghost" iconRight={ArrowRight}>
                        Analytics
                      </Button>
                    </Link>
                  }
                />
                {analytics.isLoading ? (
                  <Skeleton className="h-[260px]" />
                ) : (
                  <TrendChart
                    data={a?.trend ?? []}
                    xKey="date"
                    xFormatter={(v) => fmtDate(v + 'T12:00:00', { month: 'short', day: 'numeric' })}
                    series={[
                      { key: 'attempted', name: 'Attempted', color: CHART.primary },
                      { key: 'connected', name: 'Connected', color: CHART.cyan },
                      { key: 'qualified', name: 'Qualified', color: CHART.green },
                    ]}
                  />
                )}
              </Card>
              <Card>
                <CardHeader title="Lead status" description="AI lead temperature from analysed calls" />
                {analytics.isLoading ? (
                  <Skeleton className="h-[220px]" />
                ) : (
                  <DonutChart
                    height={180}
                    centerLabel="Scored leads"
                    data={temps.map((t: any) => ({ name: `${String(t.key).replace(/^\w/, (c: string) => c.toUpperCase())} leads`, value: t.n, color: tempColors[t.key] }))}
                  />
                )}
                <div className="mt-5 grid grid-cols-3 gap-2 border-t border-ink-100 pt-4 text-center">
                  <div>
                    <div className="font-display text-lg font-bold text-ink-950">{formatDuration(cur?.avgDuration)}</div>
                    <div className="text-[11px] text-ink-500">Avg duration</div>
                  </div>
                  <div>
                    <div className="font-display text-lg font-bold text-ink-950">{formatPercent(cur?.completionRate, 0)}</div>
                    <div className="text-[11px] text-ink-500">Completion</div>
                  </div>
                  <div>
                    <div className="font-display text-lg font-bold text-ink-950">{formatNumber(cur?.creditsConsumed)}</div>
                    <div className="text-[11px] text-ink-500">Credits used</div>
                  </div>
                </div>
              </Card>
            </div>
          </>
        ))}

      <div className="mb-6 grid gap-6 xl:grid-cols-3">
        <div className="space-y-6 xl:col-span-2">
          {can('calls.view') && <LiveCalls />}
          {can('calls.view') && (
            <Card padded={false}>
              <div className="p-5 pb-0">
                <CardHeader
                  title="Recent calls"
                  icon={PhoneCall}
                  actions={
                    <Link to="/app/calls" className="text-sm font-medium text-brand-700 hover:underline">
                      View all
                    </Link>
                  }
                />
              </div>
              {calls.isLoading ? (
                <div className="space-y-2 p-5">
                  {[0, 1, 2].map((i) => (
                    <Skeleton key={i} className="h-12" />
                  ))}
                </div>
              ) : calls.data?.items?.length ? (
                <ul className="divide-y divide-ink-100">
                  {calls.data.items.map((c: any) => (
                    <li key={c.id}>
                      <Link to={`/app/calls/${c.id}`} className="flex items-center gap-3 px-5 py-3 transition hover:bg-ink-50/70">
                        <span className={cn('inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full', c.direction === 'inbound' ? 'bg-cyan-50 text-cyan-600' : 'bg-brand-50 text-brand-600')}>
                          {c.direction === 'inbound' ? <PhoneIncoming size={16} /> : <PhoneOutgoing size={16} />}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-2">
                            <span className="truncate text-sm font-semibold text-ink-900">{fullName(c, c.toNumber)}</span>
                            {c.leadTemperature && <StatusBadge status={c.leadTemperature} />}
                          </span>
                          <span className="block truncate text-xs text-ink-500">{c.summary ?? `${c.campaignName ?? 'Inbound line'} · ${c.agentName ?? ''}`}</span>
                        </span>
                        <span className="hidden text-right sm:block">
                          <span className="block text-xs font-medium text-ink-700">{c.disposition ? (DISPOSITION_LABELS[c.disposition as CallDisposition] ?? c.disposition) : '—'}</span>
                          <span className="block text-[11px] text-ink-400">
                            {formatDuration(c.durationSec)} · {fmtRelative(c.createdAt)}
                          </span>
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : (
                <EmptyState icon={PhoneCall} title="No calls yet" description="Launch a campaign or place a test call from an agent to see calls here." />
              )}
            </Card>
          )}
        </div>

        <div className="space-y-6">
          {can('campaigns.view') && (
            <Card>
              <CardHeader
                title="Campaigns"
                icon={Megaphone}
                actions={
                  <Link to="/app/campaigns" className="text-sm font-medium text-brand-700 hover:underline">
                    All
                  </Link>
                }
              />
              {campaigns.isLoading ? (
                <Skeleton className="h-40" />
              ) : campaigns.data?.items?.length ? (
                <ul className="space-y-4">
                  {campaigns.data.items.map((c: any) => (
                    <li key={c.id}>
                      <Link to={`/app/campaigns/${c.id}`} className="block rounded-xl p-1 transition hover:bg-ink-50">
                        <div className="mb-1.5 flex items-center justify-between gap-2">
                          <span className="truncate text-sm font-semibold text-ink-900">{c.name}</span>
                          <StatusBadge status={c.status} />
                        </div>
                        <Progress value={c.stats?.progress ?? 0} size="sm" />
                        <div className="mt-1.5 flex justify-between text-[11px] text-ink-500">
                          <span>
                            {formatNumber(c.stats?.completed + c.stats?.failed + c.stats?.skipped)} / {formatNumber(c.stats?.total)} contacts
                          </span>
                          <span>{formatNumber(c.stats?.qualified)} qualified</span>
                        </div>
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : (
                <EmptyState icon={Megaphone} title="No campaigns" action={can('campaigns.manage') && <Button size="sm" onClick={() => nav('/app/campaigns/new')}>Create campaign</Button>} />
              )}
            </Card>
          )}

          {can('leads.view') && (
            <Card>
              <CardHeader
                title="Upcoming appointments"
                icon={CalendarCheck2}
                actions={
                  <Link to="/app/leads?tab=appointments" className="text-sm font-medium text-brand-700 hover:underline">
                    Calendar
                  </Link>
                }
              />
              {appts.isLoading ? (
                <Skeleton className="h-32" />
              ) : (appts.data?.items ?? []).filter((x: any) => x.status === 'scheduled').length ? (
                <ul className="space-y-3">
                  {appts.data.items
                    .filter((x: any) => x.status === 'scheduled')
                    .slice(0, 4)
                    .map((ap: any) => (
                      <li key={ap.id} className="flex items-center gap-3">
                        <span className="flex h-11 w-11 shrink-0 flex-col items-center justify-center rounded-xl bg-brand-50 text-brand-700">
                          <span className="text-[10px] font-semibold uppercase leading-none">{fmtDate(ap.startsAt, { month: 'short' })}</span>
                          <span className="font-display text-base font-bold leading-tight">{fmtDate(ap.startsAt, { day: 'numeric' })}</span>
                        </span>
                        <span className="min-w-0">
                          <span className="block truncate text-sm font-semibold text-ink-900">{fullName(ap.contact)}</span>
                          <span className="block text-xs text-ink-500">{fmtDateTime(ap.startsAt, tenant?.timezone)}</span>
                        </span>
                      </li>
                    ))}
                </ul>
              ) : (
                <p className="text-sm text-ink-500">No upcoming appointments. Agents with the booking tool add them automatically.</p>
              )}
            </Card>
          )}

          {can('agents.view') && (
            <Card>
              <CardHeader
                title="Agents & providers"
                icon={Bot}
                actions={
                  <Link to="/app/agents" className="text-sm font-medium text-brand-700 hover:underline">
                    Manage
                  </Link>
                }
              />
              <ul className="space-y-2.5">
                {(agents.data?.items ?? []).slice(0, 4).map((ag: any) => (
                  <li key={ag.id} className="flex items-center gap-3">
                    <Avatar name={ag.name} size={32} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-ink-900">{ag.name}</span>
                      <span className="block text-[11px] capitalize text-ink-500">
                        {ag.direction} · {formatNumber(ag.stats?.total)} calls
                      </span>
                    </span>
                    <StatusBadge status={ag.status} />
                  </li>
                ))}
              </ul>
              {integrations.data && (
                <div className="mt-4 space-y-2 border-t border-ink-100 pt-4">
                  {integrations.data.providers.map((p: any) => (
                    <div key={p.key} className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-medium text-ink-700">{p.name}</span>
                      <Badge tone={p.connected ? 'green' : 'amber'} dot>
                        {p.connected ? 'Connected' : 'Fallback mode'}
                      </Badge>
                    </div>
                  ))}
                </div>
              )}
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}
